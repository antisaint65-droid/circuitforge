import { useState } from 'react';
import { formatLength, fromNm, type LengthUnit, toNm } from '@/shared/core/units';
import { navigate, routeHref } from '@/shared/navigation/routes';
import { type CopperLayerCount, countCopperLayers, type DesignRules, setCopperLayerCount } from '@/shared/pcb/model';
import { exportProject, projectFileName } from '@/shared/project/exchange';
import type { ProjectDocument } from '@/shared/project/model';
import type { Checkpoint } from '@/shared/project/repository';
import { useProjects, useServices, useSettings } from '@/shared/services/context';
import { ChecksPanel } from '@/shared/ui/ChecksPanel';
import { Button, Choice, ConfirmDialog, Section, Select, TextField } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { LessonCard } from '@/shared/ui/LessonCard';
import { timeAgo } from '@/shared/ui/time';
import { Contents } from './Contents';
import { KicadFiles } from './KicadFiles';

export function ProjectScreen({ project }: { project: ProjectDocument }) {
  const { studios, saveFile } = useServices();
  const duplicate = useProjects((s) => s.duplicate);
  const remove = useProjects((s) => s.remove);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const backUp = async () => {
    const saved = await saveFile(projectFileName(project.name), exportProject(project)).catch(() => false);
    setMessage(saved ? 'Backup file created.' : 'No backup was saved.');
  };
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-3xl font-semibold">{project.name}</h1>
      {project.description && <p className="mt-1 text-muted">{project.description}</p>}

      <Section title="Checks">
        <LessonCard place="hub" lessonId="project:checks" />
        <div className="mt-3">
          <ChecksPanel project={project} place="hub" />
        </div>
      </Section>

      <Section title="Studios">
        <ul className="grid gap-2 sm:grid-cols-2">
          {studios.map((studio) => (
            <li key={studio.id}>
              <a
                href={routeHref({ page: 'studio', studio: studio.id, projectId: project.id })}
                className="flex min-h-14 items-center gap-3 rounded-md bg-panel px-4 hover:bg-raised"
              >
                <Icon name={studio.id} className="size-6 text-gold" />
                <span className="flex-1 font-semibold">{studio.shortName}</span>
                {studio.status === 'planned' && <span className="text-sm text-muted">Planned</span>}
              </a>
            </li>
          ))}
        </ul>
      </Section>

      <Contents project={project} />
      <KicadFiles project={project} />
      <Checkpoints />
      <ProjectSettings project={project} />

      <Section title="Manage">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void backUp()}>Save a backup file</Button>
          <Button
            onClick={async () => {
              const copy = await duplicate(project.id);
              if (copy.ok) navigate({ page: 'project', projectId: copy.value.id });
              else setMessage(copy.error);
            }}
          >
            Duplicate
          </Button>
          <Button onClick={() => setDeleting(true)} className="text-danger">
            Delete project
          </Button>
        </div>
        <p role="status" className="mt-2 min-h-6 text-muted">
          {message}
        </p>
      </Section>
      <ConfirmDialog
        open={deleting}
        danger
        title={`Delete ${project.name}?`}
        body="This removes the project and all of its checkpoints from this device. It cannot be undone."
        confirm="Delete project"
        onClose={() => setDeleting(false)}
        onConfirm={() => {
          navigate({ page: 'projects' });
          void remove(project.id);
        }}
      />
    </div>
  );
}

function Checkpoints() {
  const checkpoints = useProjects((s) => s.checkpoints);
  const add = useProjects((s) => s.addCheckpoint);
  const restore = useProjects((s) => s.restoreCheckpoint);
  const remove = useProjects((s) => s.removeCheckpoint);
  const [restoring, setRestoring] = useState<Checkpoint | null>(null);
  const [deleting, setDeleting] = useState<Checkpoint | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    const result = await add(`Checkpoint ${checkpoints.filter((c) => !c.automatic).length + 1}`);
    setProblem(result.ok ? null : result.error);
  };
  return (
    <Section title="Checkpoints" action={<Button onClick={() => void save()}>Save checkpoint</Button>}>
      <LessonCard place="hub" lessonId="project:checkpoints" />
      {problem && (
        <p role="alert" className="mt-2 text-danger">
          {problem}
        </p>
      )}
      {checkpoints.length === 0 && <p className="mt-2 text-muted">No checkpoints yet.</p>}
      <ul className="mt-2 divide-y divide-line">
        {checkpoints.map((checkpoint) => (
          <li key={checkpoint.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0">
              <span className="block">{checkpoint.label}</span>
              <span className="block text-sm text-muted">{timeAgo(checkpoint.createdAt)}</span>
            </span>
            <span className="flex">
              <Button look="quiet" label={`Restore ${checkpoint.label}`} onClick={() => setRestoring(checkpoint)}>
                Restore
              </Button>
              <Button look="quiet" label={`Delete ${checkpoint.label}`} onClick={() => setDeleting(checkpoint)}>
                Delete
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={restoring !== null}
        title={`Restore ${restoring?.label ?? ''}?`}
        body="The project goes back to how it was then. Its current state is saved as a checkpoint first."
        confirm="Restore"
        onClose={() => setRestoring(null)}
        onConfirm={async () => {
          if (!restoring) return;
          const result = await restore(restoring.id);
          setProblem(result.ok ? null : result.error);
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        danger
        title={`Delete ${deleting?.label ?? ''}?`}
        body="The project itself is not changed."
        confirm="Delete checkpoint"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void remove(deleting.id);
        }}
      />
    </Section>
  );
}

function ProjectSettings({ project }: { project: ProjectDocument }) {
  const edit = useProjects((s) => s.edit);
  const appUnits = useSettings((s) => s.settings.units);
  const [problem, setProblem] = useState<string | null>(null);
  const units: LengthUnit = project.settings.units ?? appUnits;

  const copperLayers = countCopperLayers(project.pcb);
  const ruleField = (key: keyof DesignRules, label: string) => (
    <TextField
      label={label}
      suffix={units}
      inputMode="decimal"
      value={String(Number(fromNm(project.pcb.designRules[key], units).toFixed(4)))}
      validate={(text) => (toNm(Number(text), units) > 0 ? null : `Enter a number above zero, in ${units}.`)}
      onCommit={(text) =>
        edit(
          (doc) => ({
            ...doc,
            pcb: { ...doc.pcb, designRules: { ...doc.pcb.designRules, [key]: toNm(Number(text), units) } },
          }),
          'Change board limit',
          `${label}: ${formatLength(project.pcb.designRules[key], units)} to ${formatLength(toNm(Number(text), units), units)}`,
        )
      }
    />
  );
  return (
    <Section title="Project settings">
      <div className="space-y-4">
        <TextField
          label="Name"
          value={project.name}
          validate={(text) => (text.trim() ? null : 'A project needs a name.')}
          onCommit={(text) => edit((doc) => ({ ...doc, name: text.trim() }), 'Rename project', `${project.name} to ${text.trim()}`)}
        />
        <TextField
          label="Description"
          value={project.description}
          onCommit={(text) => edit((doc) => ({ ...doc, description: text.trim() }), 'Edit description')}
        />
        <Select
          label="Units"
          value={project.settings.units ?? 'app'}
          options={[
            { value: 'app', label: `Same as app (${appUnits})` },
            { value: 'mm', label: 'Millimetres (mm)' },
            { value: 'mil', label: 'Mils (mil)' },
          ]}
          onChange={(value) =>
            edit(
              (doc) => ({ ...doc, settings: { ...doc.settings, units: value === 'app' ? undefined : value } }),
              'Change project units',
              value === 'app' ? 'same as app' : value,
            )
          }
        />
        {/* The 3D Studio offers up to 12. Another count is listed here only while the board has it. */}
        <Choice
          label="Copper layers"
          value={String(copperLayers)}
          options={[...new Set([2, 4, copperLayers])].map((count) => ({ value: String(count), label: `${count} layers` }))}
          onChange={(value) => {
            const pcb = setCopperLayerCount(project.pcb, Number(value) as CopperLayerCount);
            setProblem(pcb.ok ? null : pcb.error);
            if (pcb.ok) edit((doc) => ({ ...doc, pcb: pcb.value }), 'Change copper layers', `${copperLayers} to ${value}`);
          }}
        />
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {ruleField('minTrackWidth', 'Minimum track width')}
          {ruleField('minClearance', 'Minimum clearance')}
          {ruleField('minViaDrill', 'Minimum via drill')}
          {ruleField('minEdgeClearance', 'Minimum gap to board edge')}
        </div>
        <p>
          <a href={routeHref({ page: 'rules', projectId: project.id })} className="inline-flex min-h-11 items-center text-gold underline underline-offset-4">
            Manufacturing profile, your own rules and voltage domains
          </a>
        </p>
      </div>
    </Section>
  );
}
