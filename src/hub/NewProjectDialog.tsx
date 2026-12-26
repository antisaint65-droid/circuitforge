import { useState } from 'react';
import { navigate } from '@/shared/navigation/routes';
import { createFromTemplate, PROJECT_TEMPLATES, type TemplateId } from '@/shared/project/templates';
import { useProjects } from '@/shared/services/context';
import { Button, Dialog, PlainInput } from '@/shared/ui/controls';

export function NewProjectDialog({ open, onClose, template }: { open: boolean; onClose: () => void; template?: TemplateId }) {
  return (
    <Dialog title="New project" open={open} onClose={onClose}>
      <NewProjectForm onDone={onClose} initial={template ?? 'blank'} />
    </Dialog>
  );
}

function NewProjectForm({ onDone, initial }: { onDone: () => void; initial: TemplateId }) {
  const add = useProjects((s) => s.add);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState<TemplateId>(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const project = await add(createFromTemplate(template, { name, description }));
      // Ask the browser not to evict our data when the phone runs low on space.
      void navigator.storage?.persist?.().catch(() => false);
      onDone();
      navigate({ page: 'project', projectId: project.id });
    } catch {
      setProblem('The project could not be saved. Free some space on this device and try again.');
      setBusy(false);
    }
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <PlainInput label="Name" value={name} onChange={setName} placeholder="Untitled project" />
      <PlainInput label="Description (optional)" value={description} onChange={setDescription} />
      <fieldset>
        <legend className="mb-1 text-sm text-muted">Start from</legend>
        <div className="space-y-2">
          {PROJECT_TEMPLATES.map((option) => (
            <label
              key={option.id}
              className="flex cursor-pointer items-start gap-3 rounded-md border border-line p-3 has-checked:border-gold"
            >
              <input
                type="radio"
                name="template"
                className="mt-1 size-5 accent-gold"
                checked={template === option.id}
                onChange={() => setTemplate(option.id)}
              />
              <span>
                <span className="block font-semibold">{option.name}</span>
                <span className="block text-muted">{option.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {problem && (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      )}
      <Button type="submit" look="primary" disabled={busy} className="w-full">
        Create project
      </Button>
    </form>
  );
}
