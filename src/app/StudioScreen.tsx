import { Component, type ComponentType, lazy, type LazyExoticComponent, memo, type ReactNode, Suspense, useMemo, useState } from 'react';
import { routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { useProjects, useServices } from '@/shared/services/context';
import { createStudioGateway, sameForStudio, type StudioManifest, type StudioProps } from '@/shared/studio/contract';
import type { StudioId } from '@/shared/studio/ids';
import { Button } from '@/shared/ui/controls';

/** The studio's code did not arrive. Different from a crash: nothing is wrong with the studio or the project. */
class StudioLoadError extends Error {}

const loaded = new Map<StudioId, LazyExoticComponent<ComponentType<StudioProps>>>();
function studioComponent(manifest: StudioManifest) {
  const known = loaded.get(manifest.id);
  if (known) return known;
  const component = lazy(() =>
    manifest.load().catch(() => {
      throw new StudioLoadError();
    }),
  );
  loaded.set(manifest.id, component);
  return component;
}

/** One studio failing must not take the Hub, or unsaved work, down with it. */
class StudioBoundary extends Component<{ children: ReactNode; onRetry: () => void }, { problem: 'load' | 'crash' | null }> {
  override state: { problem: 'load' | 'crash' | null } = { problem: null };
  static getDerivedStateFromError(error: unknown) {
    return { problem: error instanceof StudioLoadError ? ('load' as const) : ('crash' as const) };
  }
  override render() {
    const { problem } = this.state;
    if (!problem) return this.props.children;
    return (
      <div role="alert" className="mx-auto max-w-2xl space-y-4 px-4 py-6">
        <p>
          {problem === 'load'
            ? 'This studio could not be downloaded. Check your connection, then try again.'
            : 'This studio stopped working. Your project was not changed by this, and everything else still works.'}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button look="primary" onClick={this.props.onRetry}>
            Try again
          </Button>
          <Button onClick={() => window.location.reload()}>Reload the app</Button>
        </div>
      </div>
    );
  }
}

/** Everything inside the frame. It redraws when the design changes, and not for saves, checks or the header. */
const StudioStage = memo(
  function StudioStage({ manifest, project, item }: { manifest: StudioManifest; project: ProjectDocument | null; item?: string }) {
    const { engineering } = useServices();
    const edit = useProjects((s) => s.edit);
    const transact = useProjects((s) => s.transact);
    const gateway = useMemo(() => createStudioGateway(manifest, edit, transact), [manifest, edit, transact]);
    const api = useMemo(() => engineering.forStudio(manifest), [engineering, manifest]);
    const [attempt, setAttempt] = useState(0);
    const Studio = studioComponent(manifest);
    return (
      <StudioBoundary
        key={attempt}
        onRetry={() => {
          // React remembers a failed download, so ask with a fresh component.
          loaded.delete(manifest.id);
          setAttempt((n) => n + 1);
        }}
      >
        <Suspense
          fallback={
            <p role="status" className="p-6 text-muted">
              Opening {manifest.name}…
            </p>
          }
        >
          <Studio manifest={manifest} project={project} item={item} api={api} gateway={gateway} />
        </Suspense>
      </StudioBoundary>
    );
  },
  (a, b) => a.manifest === b.manifest && a.item === b.item && sameForStudio(a.project, b.project),
);

export function StudioScreen({ studioId, project, item }: { studioId: StudioId; project: ProjectDocument | null; item?: string }) {
  const { studios } = useServices();
  const manifest = studios.find((s) => s.id === studioId)!;
  const projectId = project?.id ?? null;
  return (
    <div>
      <div className="mx-auto max-w-3xl px-4 pt-4">
        <h1 className="text-2xl font-semibold">{manifest.name}</h1>
        <nav aria-label="Switch studio" className="-mx-4 mt-2 flex overflow-x-auto border-b border-line px-4">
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
      {!project && manifest.needsProject && (
        <p className="mx-auto max-w-2xl px-4 pt-6">
          No project is open.{' '}
          <a href={routeHref({ page: 'projects' })} className="text-gold underline underline-offset-4">
            Choose or create one
          </a>{' '}
          to use this studio.
        </p>
      )}
      <StudioStage key={studioId} manifest={manifest} project={project} item={item} />
    </div>
  );
}
