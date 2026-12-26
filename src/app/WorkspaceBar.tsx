import { memo, useEffect, useState } from 'react';
import type { ProjectDocument } from '@/shared/project/model';
import { navigate, routeHref } from '@/shared/navigation/routes';
import { useProjects, useServices } from '@/shared/services/context';
import type { StudioId } from '@/shared/studio/ids';
import { ChangeList } from '@/shared/ui/ChangeList';
import { Button, Dialog } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { useChecks } from '@/shared/ui/useChecks';
import { useRevisions } from '@/shared/ui/useRevisions';
import type { ValidationReport } from '@/shared/validation/model';

export type WorkspacePlace = StudioId | 'overview' | 'revisions' | 'rules';

/**
 * The strip above every project page and studio. It subscribes to the store by
 * itself, piece by piece, so a save or a new check result redraws this strip
 * and not the studio under it.
 */
export const WorkspaceBar = memo(function WorkspaceBar({ place }: { place: WorkspacePlace }) {
  const { studios } = useServices();
  const project = useProjects((s) => s.current);
  const [open, setOpen] = useState(false);
  const projectId = project?.id;
  // Back and Forward move the page under the drawer, so it should not stay in the way.
  useEffect(() => setOpen(false), [place, projectId]);
  if (!project) return null;
  const where =
    place === 'overview' ? 'Overview' : place === 'revisions' ? 'Revisions' : place === 'rules' ? 'Rules and limits' : (studios.find((s) => s.id === place)?.shortName ?? '');
  return (
    <section aria-label="Project workspace" className="flex items-stretch border-b border-line bg-panel">
      <a
        href={routeHref({ page: 'project', projectId: project.id })}
        className="flex min-h-12 min-w-0 flex-1 flex-col justify-center px-4 py-1 hover:bg-raised"
      >
        <span className="truncate font-semibold">{project.name}</span>
        <span className="truncate text-sm text-muted">
          {where} · Revision {project.revision}
        </span>
      </a>
      <button
        type="button"
        aria-label="Project panel"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="flex min-h-12 items-center gap-3 px-4 hover:bg-raised"
      >
        <CheckBadge project={project} />
        <Icon name="panel" className="size-5 text-muted" />
      </button>
      <Dialog title="Project panel" open={open} onClose={() => setOpen(false)} drawer>
        <WorkspacePanel project={project} where={where} onDone={() => setOpen(false)} />
      </Dialog>
    </section>
  );
});

/** Errors and warnings from the real checks. Shows nothing at all until they have run. */
function CheckBadge({ project }: { project: ProjectDocument }) {
  const report = useChecks(project);
  if (!report) return null;
  const { error, warning } = report.counts;
  return (
    <span data-testid="check-badge" className="flex gap-3">
      {error > 0 && <Count icon="error" color="text-danger" count={error} word="error" />}
      {(warning > 0 || report.failedRules.length > 0) && (
        <Count icon="warning" color="text-warn" count={warning + report.failedRules.length} word="warning" />
      )}
    </span>
  );
}
function Count(props: { icon: 'error' | 'warning'; color: string; count: number; word: string }) {
  return (
    <span className={`flex items-center gap-1 ${props.color}`}>
      <Icon name={props.icon} className="size-5" />
      <span>{props.count}</span>
      <span className="sr-only">{props.count === 1 ? props.word : `${props.word}s`}</span>
    </span>
  );
}

function describeChecks(project: ProjectDocument, report: ValidationReport | null): string {
  if (!report) return 'Checking…';
  if (project.components.length === 0) return 'Nothing to check yet';
  const { error, warning, info } = report.counts;
  const parts = [
    error && `${error} ${error === 1 ? 'error' : 'errors'}`,
    warning && `${warning} ${warning === 1 ? 'warning' : 'warnings'}`,
    info && `${info} ${info === 1 ? 'note' : 'notes'}`,
    report.failedRules.length && `${report.failedRules.length} could not run`,
    report.muted?.length && `${report.muted.length} ${report.muted.length === 1 ? 'check' : 'checks'} muted`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No problems found by the current checks';
}

function WorkspacePanel({ project, where, onDone }: { project: ProjectDocument; where: string; onDone: () => void }) {
  const { engineering } = useServices();
  const saveState = useProjects((s) => s.saveState);
  const unsaved = useProjects((s) => s.unsavedCount);
  const undoLabel = useProjects((s) => s.undoLabel);
  const redoLabel = useProjects((s) => s.redoLabel);
  const addCheckpoint = useProjects((s) => s.addCheckpoint);
  const report = useChecks(project);
  const revisions = useRevisions();
  const [message, setMessage] = useState<string | null>(null);

  const changes = `${unsaved} unsaved ${unsaved === 1 ? 'change' : 'changes'}`;
  const saving = {
    saved: 'All changes saved',
    saving: `Saving ${changes}`,
    conflict: `${changes}, held back by a conflict`,
    failed: `${changes}, last save failed`,
  }[saveState];
  const facts: [string, string][] = [
    ['Project', project.name],
    ['Open in', where],
    ['Revision', `${project.revision}, saved ${new Date(project.updatedAt).toLocaleString()}`],
    ['Saving', saving],
    ['Checks', describeChecks(project, report)],
  ];
  const go = (page: 'project' | 'revisions') => {
    onDone();
    navigate({ page, projectId: project.id });
  };
  return (
    <div className="space-y-5">
      <dl data-testid="workspace-facts" className="divide-y divide-line">
        {facts.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-2">
            <dt className="text-muted">{label}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={!undoLabel} onClick={() => void engineering.api.undo()} label={undoLabel ? `Undo ${undoLabel}` : 'Nothing to undo'}>
          <Icon name="undo" className="size-5" />
          Undo
        </Button>
        <Button disabled={!redoLabel} onClick={() => void engineering.api.redo()} label={redoLabel ? `Redo ${redoLabel}` : 'Nothing to redo'}>
          <Icon name="redo" className="size-5" />
          Redo
        </Button>
        <Button
          onClick={async () => {
            const result = await addCheckpoint(`From ${where}, revision ${project.revision}`);
            setMessage(result.ok ? 'Checkpoint saved.' : result.error);
          }}
        >
          Keep a checkpoint
        </Button>
        <Button onClick={() => go('project')}>See the checks</Button>
      </div>
      <p role="status" className="text-muted empty:hidden">
        {message}
      </p>
      <div>
        <h3 className="font-semibold">Recent activity</h3>
        {revisions?.length ? (
          <ChangeList revisions={revisions} limit={5} />
        ) : (
          <p className="mt-1 text-muted">{revisions ? 'Nothing logged yet.' : 'Reading the log…'}</p>
        )}
        <button
          type="button"
          onClick={() => go('revisions')}
          className="inline-flex min-h-11 items-center text-gold underline underline-offset-4"
        >
          All revisions
        </button>
      </div>
    </div>
  );
}
