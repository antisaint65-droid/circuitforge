import { useRef, useState } from 'react';
import { navigate } from '@/shared/navigation/routes';
import { importProject } from '@/shared/project/exchange';
import { useProjects } from '@/shared/services/context';
import { Button, Dialog, PlainInput } from '@/shared/ui/controls';
import { KicadImport } from './KicadImport';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectRow } from './ProjectRow';

const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

export function ProjectsScreen() {
  const summaries = useProjects((s) => s.summaries);
  const add = useProjects((s) => s.add);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [kicad, setKicad] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const importFile = async (file: File) => {
    setProblem(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setProblem('That file is larger than 50 MB, so it was not opened.');
      return;
    }
    const project = importProject(await file.text());
    if (!project.ok) {
      setProblem(project.error);
      return;
    }
    const stored = await add(project.value);
    navigate({ page: 'project', projectId: stored.id });
  };

  const wanted = query.trim().toLowerCase();
  const shown = summaries.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(wanted));
  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <h1 className="text-3xl font-semibold">Projects</h1>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button look="primary" onClick={() => setCreating(true)}>
          New project
        </Button>
        <Button onClick={() => picker.current?.click()}>Import a backup</Button>
        <Button onClick={() => setKicad(true)}>Import from KiCad</Button>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          className="hidden"
          aria-label="Project backup file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void importFile(file).catch(() => setProblem('That project could not be saved on this device.'));
          }}
        />
      </div>
      {problem && (
        <p role="alert" className="mt-3 text-danger">
          {problem}
        </p>
      )}
      {summaries.length > 0 && (
        <div className="mt-6">
          <PlainInput label="Search projects" value={query} onChange={setQuery} />
        </div>
      )}
      <ul className="-mx-3 mt-4">
        {shown.map((project) => (
          <li key={project.id}>
            <ProjectRow project={project} />
          </li>
        ))}
      </ul>
      {shown.length === 0 && (
        <p className="mt-4 text-muted">
          {summaries.length === 0 ? 'No projects on this device yet.' : 'No project matches that search.'}
        </p>
      )}
      <Dialog title="Import from KiCad" open={kicad} onClose={() => setKicad(false)}>
        <KicadImport />
      </Dialog>
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
