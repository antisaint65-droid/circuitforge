import { Component, type ComponentType, lazy, type LazyExoticComponent, type ReactNode, Suspense, useMemo } from 'react';
import { routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { useProjects, useServices } from '@/shared/services/context';
import { createStudioGateway, type StudioManifest, type StudioProps } from '@/shared/studio/contract';
import type { StudioId } from '@/shared/studio/ids';
import { Icon } from '@/shared/ui/Icon';

const loaded = new Map<StudioId, LazyExoticComponent<ComponentType<StudioProps>>>();
function studioComponent(manifest: StudioManifest) {
  const component = loaded.get(manifest.id) ?? lazy(manifest.load);
  loaded.set(manifest.id, component);
  return component;
}

/** One studio crashing must not take the Hub, or unsaved work, down with it. */
class StudioBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p role="alert" className="p-6 text-danger">
        This studio stopped working. Your saved project was not changed. Go back to the Hub, or reload the page to try again.
      </p>
    );
  }
}

export function StudioScreen({ studioId, project }: { studioId: StudioId; project: ProjectDocument | null }) {
  const { studios, engineering } = useServices();
  const edit = useProjects((s) => s.edit);
  const transact = useProjects((s) => s.transact);
  const manifest = studios.find((s) => s.id === studioId)!;
  const gateway = useMemo(() => createStudioGateway(manifest, edit, transact), [manifest, edit, transact]);
  const api = useMemo(() => engineering.forStudio(manifest), [engineering, manifest]);
  const Studio = studioComponent(manifest);
  const projectId = project?.id ?? null;
  return (
    <div>
      <div className="border-b border-line bg-panel">
        <div className="mx-auto max-w-2xl px-4 pt-4">
          <a
            href={routeHref(projectId ? { page: 'project', projectId } : { page: 'hub' })}
            className="-ml-1 inline-flex min-h-11 items-center gap-1 text-muted hover:text-ink"
          >
            <Icon name="back" className="size-5" />
            {project?.name ?? 'Hub'}
          </a>
          <h1 className="text-2xl font-semibold">{manifest.name}</h1>
          <nav aria-label="Switch studio" className="-mx-4 mt-3 flex overflow-x-auto px-4">
            {studios.map((studio) => (
              <a
                key={studio.id}
                href={routeHref({ page: 'studio', studio: studio.id, projectId })}
                aria-current={studio.id === studioId ? 'page' : undefined}
                className="flex min-h-11 shrink-0 items-center border-b-2 border-transparent px-3 text-muted aria-[current=page]:border-gold aria-[current=page]:text-ink"
              >
                {studio.shortName}
              </a>
            ))}
          </nav>
        </div>
      </div>
      {!project && manifest.needsProject && (
        <p className="mx-auto max-w-2xl px-4 pt-6">
          No project is open.{' '}
          <a href={routeHref({ page: 'projects' })} className="text-gold underline underline-offset-4">
            Choose or create one
          </a>{' '}
          to use this studio.
        </p>
      )}
      <StudioBoundary key={studioId}>
        <Suspense fallback={<p className="p-6 text-muted">Opening {manifest.name}…</p>}>
          <Studio manifest={manifest} project={project} api={api} gateway={gateway} />
        </Suspense>
      </StudioBoundary>
    </div>
  );
}
