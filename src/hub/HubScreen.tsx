import { useEffect, useState } from 'react';
import { routeHref } from '@/shared/navigation/routes';
import { PROJECT_TEMPLATES, type TemplateId } from '@/shared/project/templates';
import { useProjects, useServices } from '@/shared/services/context';
import { ChangeList } from '@/shared/ui/ChangeList';
import { Section } from '@/shared/ui/controls';
import { Icon, type IconName } from '@/shared/ui/Icon';
import { LessonCard } from '@/shared/ui/LessonCard';
import { useRevisions } from '@/shared/ui/useRevisions';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectRow } from './ProjectRow';
import { StudioBoard } from './StudioBoard';

const LINK = 'inline-flex min-h-11 items-center text-gold underline underline-offset-4';

export function HubScreen() {
  const current = useProjects((s) => s.current);
  const summaries = useProjects((s) => s.summaries);
  const startProblem = useProjects((s) => s.startProblem);
  // The dialog is one form; a template card opens it with that template chosen.
  const [creating, setCreating] = useState<TemplateId | null>(null);
  const create = () => setCreating('blank');
  return (
    <div className="mx-auto max-w-6xl md:grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:items-start md:gap-8 md:p-6">
      <h1 className="sr-only">CircuitForge Hub</h1>
      <div>
        <StudioBoard project={current} onNew={create} />
        <div className="grid grid-cols-2 gap-2 px-4 pt-4 md:px-0">
          <Action icon="add" label="New project" onClick={create} />
          <Action icon="projects" label="Open project" href={routeHref({ page: 'projects' })} />
          <Action icon="search" label="Search" href={routeHref({ page: 'search' })} />
          <Action
            icon="revisions"
            label="Revisions"
            href={current ? routeHref({ page: 'revisions', projectId: current.id }) : null}
            unavailable="Open a project first"
          />
        </div>
      </div>
      <div className="px-4 pt-5 pb-8 md:p-0">
        {startProblem && (
          <p role="alert" className="mb-4 text-danger">
            Your last project could not be opened. {startProblem.message}{' '}
            <a
              href={routeHref({ page: 'project', projectId: startProblem.projectId })}
              className="text-gold underline underline-offset-4"
            >
              See what you can do
            </a>
          </p>
        )}
        <LessonCard place="hub" lessonId="hub:one-project" />
        <Section title="Recent projects">
          {summaries.length === 0 ? (
            <p className="text-muted">Your projects appear here. To look around first, start from an example below.</p>
          ) : (
            <>
              <ul className="-mx-3">
                {summaries.slice(0, 4).map((project) => (
                  <li key={project.id}>
                    <ProjectRow project={project} />
                  </li>
                ))}
              </ul>
              <a href={routeHref({ page: 'projects' })} className={`mt-2 ${LINK}`}>
                Manage all projects
              </a>
            </>
          )}
        </Section>
        {current && <Activity projectId={current.id} />}
        <Section title="Start from a template">
          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
            {PROJECT_TEMPLATES.map((template) => (
              <li key={template.id}>
                <button
                  type="button"
                  onClick={() => setCreating(template.id)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-raised"
                >
                  <Icon name="template" className="size-5 text-gold" />
                  <span>
                    <span className="block font-semibold">{template.name}</span>
                    <span className="block text-sm text-muted">{template.description}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
        <Section title="Component library">
          <LibraryShelf projectId={current?.id ?? null} />
        </Section>
      </div>
      <NewProjectDialog open={creating !== null} template={creating ?? undefined} onClose={() => setCreating(null)} />
    </div>
  );
}

function LibraryShelf({ projectId }: { projectId: string | null }) {
  const { library } = useServices();
  const { components, drafts, status } = library.store();
  useEffect(() => void library.start(), [library]);
  const own = components.filter((c) => c.source !== 'builtin').length;
  const to = (item?: string) => routeHref({ page: 'studio', studio: 'library', projectId, ...(item && { item }) });
  return (
    <>
      <p className="text-muted">
        {components.length - own} built-in parts and {status === 'ready' ? own : '…'} of your own. Search, compare, import from KiCad, or make a part with its symbol and footprint.
      </p>
      <div className="flex flex-wrap gap-x-6">
        <a href={to()} className={LINK}>
          Open the library
        </a>
        <a href={to('import')} className={LINK}>
          Import parts
        </a>
        {drafts[0] && (
          <a href={to(`edit-${drafts[0].id}`)} className={LINK}>
            Continue {drafts[0].name || 'your unfinished part'}
          </a>
        )}
      </div>
    </>
  );
}

function Activity({ projectId }: { projectId: string }) {
  const revisions = useRevisions();
  if (!revisions?.length) return null;
  return (
    <Section title="Recent activity">
      <ChangeList revisions={revisions} limit={3} />
      <a href={routeHref({ page: 'revisions', projectId })} className={LINK}>
        All revisions
      </a>
    </Section>
  );
}

function Action(props: { icon: IconName; label: string; href?: string | null; onClick?: () => void; unavailable?: string }) {
  const look = 'flex min-h-14 items-center gap-3 rounded-lg border border-line bg-panel px-4 text-left font-semibold';
  const content = (
    <>
      <Icon name={props.icon} className="size-5 text-gold" />
      {props.label}
    </>
  );
  if (props.onClick) {
    return (
      <button type="button" onClick={props.onClick} className={`${look} hover:bg-raised`}>
        {content}
      </button>
    );
  }
  if (props.href) {
    return (
      <a href={props.href} className={`${look} hover:bg-raised`}>
        {content}
      </a>
    );
  }
  return (
    <div aria-disabled="true" className={`${look} text-muted`}>
      <Icon name={props.icon} className="size-5" />
      <span>
        {props.label}
        <span className="block text-sm font-normal">{props.unavailable}</span>
      </span>
    </div>
  );
}
