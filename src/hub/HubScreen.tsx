import { useState } from 'react';
import { routeHref } from '@/shared/navigation/routes';
import { useProjects } from '@/shared/services/context';
import { Button, Section } from '@/shared/ui/controls';
import { LessonCard } from '@/shared/ui/LessonCard';
import { NewProjectDialog } from './NewProjectDialog';
import { ProjectRow } from './ProjectRow';
import { StudioBoard } from './StudioBoard';

export function HubScreen() {
  const current = useProjects((s) => s.current);
  const summaries = useProjects((s) => s.summaries);
  const startProblem = useProjects((s) => s.startProblem);
  const [creating, setCreating] = useState(false);
  return (
    <div className="mx-auto max-w-6xl md:grid md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] md:gap-8 md:p-6">
      <h1 className="sr-only">CircuitForge Hub</h1>
      <StudioBoard project={current} onNew={() => setCreating(true)} />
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
        <Section
          title="Recent projects"
          action={
            <Button look="primary" onClick={() => setCreating(true)}>
              New project
            </Button>
          }
        >
          {summaries.length === 0 ? (
            <p className="text-muted">
              Your projects appear here. To look around first, start one from the LED indicator example.
            </p>
          ) : (
            <>
              <ul className="-mx-3">
                {summaries.slice(0, 4).map((project) => (
                  <li key={project.id}>
                    <ProjectRow project={project} />
                  </li>
                ))}
              </ul>
              <a
                href={routeHref({ page: 'projects' })}
                className="mt-2 inline-flex min-h-11 items-center text-gold underline underline-offset-4"
              >
                Manage all projects
              </a>
            </>
          )}
        </Section>
      </div>
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
