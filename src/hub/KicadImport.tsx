import { useRef, useState } from 'react';
import type { KicadImport as Finished, SourceFile } from '@/shared/kicad/projectImport';
import { navigate } from '@/shared/navigation/routes';
import { useProjects, useServices } from '@/shared/services/context';
import { Button } from '@/shared/ui/controls';
import { sha256Of } from '@/shared/core/hash';
import { KicadNotes } from './KicadNotes';

/** Before anything is read: what a phone can hold. The reader has its own, stricter limits. */
const MOST_BYTES = 100 * 1024 * 1024;

type Step = { at: 'choose' } | { at: 'reading' } | { at: 'which'; files: SourceFile[]; designs: string[] } | { at: 'look' | 'saving'; found: Finished } | { at: 'lost'; projectId: string; files: number };

/** Reads files, shows what came of it, and only then makes a project. It never touches one that exists. */
export function KicadImport() {
  const { kicad, records } = useServices();
  const add = useProjects((s) => s.add);
  const [step, setStep] = useState<Step>({ at: 'choose' });
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const read = async (files: SourceFile[], design?: string) => {
    setStep({ at: 'reading' });
    const result = await kicad.read(files, design).catch(() => null);
    if (!result?.ok) {
      setProblem(result ? result.error : 'The files could not be read, so nothing was imported.');
      setStep({ at: 'choose' });
    } else if (result.value.kind === 'choose') setStep({ at: 'which', files, designs: result.value.designs });
    else setStep({ at: 'look', found: result.value.result });
  };
  const chosen = async (list: FileList) => {
    setProblem(null);
    const picked = [...list];
    if (picked.reduce((n, f) => n + f.size, 0) > MOST_BYTES) return setProblem('Those files are larger than 100 MB together, so they were not opened.');
    setStep({ at: 'reading' });
    await read(await Promise.all(picked.map(async (f) => ({ path: f.webkitRelativePath || f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
  };
  const keep = async (found: Finished) => {
    setStep({ at: 'saving', found });
    try {
      const stored = await add(found.project);
      let kept = 0;
      for (const { path, data } of found.originals) {
        const saved = await records.add('source_file', { projectId: stored.id, projectRevision: stored.revision, path, data, sha256: await sha256Of(data) }).catch(() => null);
        if (saved?.ok) kept++;
      }
      // The project itself is safe either way, so a full phone only costs the copies.
      if (kept < found.originals.length) setStep({ at: 'lost', projectId: stored.id, files: found.originals.length - kept });
      else navigate({ page: 'project', projectId: stored.id });
    } catch {
      setProblem('The project could not be saved on this device. Nothing was kept.');
      setStep({ at: 'look', found });
    }
  };

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return (
    <div className="space-y-4">
      {problem && (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      )}
      {step.at === 'choose' && (
        <>
          <p>Choose a .zip of the project’s folder, or its .kicad_pro, .kicad_sch and .kicad_pcb files together. A .net netlist works too.</p>
          <p className="text-muted">It becomes a new project. Your files are only read, and an exact copy of each is kept with the project. KiCad 6 or later.</p>
          <Button look="primary" onClick={() => picker.current?.click()}>
            Choose files
          </Button>
          <input
            ref={picker}
            type="file"
            multiple
            className="hidden"
            aria-label="KiCad project files"
            onChange={(e) => {
              const { files } = e.target;
              if (files?.length) void chosen(files).catch(() => setProblem('The files could not be opened.'));
              e.target.value = '';
            }}
          />
        </>
      )}
      {step.at === 'reading' && <p role="status">Reading the design and working out its connections…</p>}
      {step.at === 'which' && (
        <>
          <p>There are several designs in there. Which one?</p>
          <ul className="space-y-2">
            {step.designs.map((d) => (
              <li key={d}>
                <Button className="w-full justify-start break-all" onClick={() => void read(step.files, d)}>
                  {d.replace(/\.kicad_pro$/, '')}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {step.at === 'lost' && (
        <>
          <p role="alert" className="text-warn">
            The project was made, but there was no room to keep {plural(step.files, 'original file')}. Hold on to your own copy.
          </p>
          <Button look="primary" onClick={() => navigate({ page: 'project', projectId: step.projectId })}>
            Open the project
          </Button>
        </>
      )}
      {(step.at === 'look' || step.at === 'saving') && (
        <>
          <p role="status" className="text-lg">
            <span className="font-semibold">{step.found.project.name}</span>: {plural(step.found.counts.sheets, 'sheet')}, {plural(step.found.counts.parts, 'part')}, {plural(step.found.counts.nets, 'net')}
            {step.found.counts.tracks > 0 && `, ${plural(step.found.counts.tracks, 'track piece')}`}
          </p>
          <Button look="primary" disabled={step.at === 'saving'} onClick={() => void keep(step.found)}>
            {step.at === 'saving' ? 'Saving…' : 'Make the project'}
          </Button>
          <KicadNotes notes={step.found.notes} />
        </>
      )}
    </div>
  );
}
