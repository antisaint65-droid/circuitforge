import { useEffect, useState } from 'react';
import type { KicadExport } from '@/shared/kicad/projectExport';
import { writeZip } from '@/shared/kicad/zip';
import { safeFileName } from '@/shared/library/exchange';
import type { ProjectDocument } from '@/shared/project/model';
import type { SourceFileRecord } from '@/shared/records/model';
import { useServices } from '@/shared/services/context';
import { Button, Dialog, Section } from '@/shared/ui/controls';
import { KicadNotes } from './KicadNotes';

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Out to KiCad, and the untouched originals of what came from it. */
export function KicadFiles({ project }: { project: ProjectDocument }) {
  const { kicad, records, saveFile } = useServices();
  const [originals, setOriginals] = useState<SourceFileRecord[]>([]);
  const [state, setState] = useState<{ at: 'idle' | 'working' } | { at: 'ready'; made: KicadExport }>({ at: 'idle' });
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    records.list(project.id, 'source_file').then(
      ({ records: found }) => here && setOriginals(found.sort((a, b) => (a.path < b.path ? -1 : 1))),
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [records, project.id]);

  const make = async () => {
    setMessage(null);
    setState({ at: 'working' });
    const result = await kicad.write(project).catch(() => null);
    if (result?.ok) return setState({ at: 'ready', made: result.value });
    setState({ at: 'idle' });
    setMessage(result ? result.error : 'The files could not be made.');
  };
  const save = async (name: string, files: { path: string; data: Uint8Array }[]) => {
    const saved = await saveFile(name, writeZip(files, Date.now())).catch(() => false);
    setMessage(saved ? `${name} was saved.` : 'Nothing was saved.');
  };
  const base = safeFileName(project.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-')) || 'project';
  return (
    <Section title="KiCad">
      <div className="space-y-3">
        <Button disabled={state.at === 'working'} onClick={() => void make()}>
          {state.at === 'working' ? 'Making the files…' : 'Export for KiCad'}
        </Button>
        {originals.length > 0 && (
          <div>
            <p className="text-muted">
              This project came from {originals.length === 1 ? 'a KiCad file' : `${originals.length} KiCad files`} ({size(originals.reduce((n, f) => n + f.data.length, 0))}). The originals are kept exactly as they were. They are not part of a backup file.
            </p>
            <Button className="mt-2" onClick={() => void save(`${base}-originals.zip`, originals.map((f) => ({ path: f.path, data: f.data })))}>
              Save the originals
            </Button>
          </div>
        )}
        <p role="status" className="text-muted empty:hidden">
          {message}
        </p>
      </div>
      <Dialog title="Export for KiCad" open={state.at === 'ready'} onClose={() => setState({ at: 'idle' })}>
        {state.at === 'ready' && (
          <div className="space-y-4">
            <p>
              {state.made.files.length} files for KiCad 8 or later, in one .zip. This app read them back and found the same connections, pin by pin.
            </p>
            <Button
              look="primary"
              onClick={() => {
                const encode = new TextEncoder();
                void save(`${base}-kicad.zip`, state.made.files.map((f) => ({ path: f.path, data: encode.encode(f.text) })));
                setState({ at: 'idle' });
              }}
            >
              Save the .zip
            </Button>
            <KicadNotes notes={state.made.notes} />
          </div>
        )}
      </Dialog>
    </Section>
  );
}
