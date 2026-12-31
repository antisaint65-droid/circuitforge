import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { HubScreen } from '@/hub/HubScreen';
import { PerformanceTestScreen } from '@/hub/PerformanceTestScreen';
import { PreferencesScreen } from '@/hub/PreferencesScreen';
import { ProjectScreen } from '@/hub/ProjectScreen';
import { ProjectsScreen } from '@/hub/ProjectsScreen';
import { RulesScreen } from '@/hub/RulesScreen';
import { RevisionsScreen } from '@/hub/RevisionsScreen';
import { SearchScreen } from '@/hub/SearchScreen';
import { navigate, parseRoute, type Route, routeHref } from '@/shared/navigation/routes';
import { useProjects, useServices } from '@/shared/services/context';
import { Button } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { StudioScreen } from './StudioScreen';
import { WorkspaceBar } from './WorkspaceBar';

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

const TABS = [
  { page: 'hub', label: 'Hub' },
  { page: 'projects', label: 'Projects' },
  { page: 'search', label: 'Search' },
  { page: 'preferences', label: 'Settings' },
] as const;

export function App() {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash);
  const route = parseRoute(hash);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [hash]);

  const activeTab =
    route.page === 'benchmark' ? 'preferences' : route.page === 'project' || route.page === 'revisions' || route.page === 'rules' ? 'projects' : route.page === 'studio' ? 'hub' : route.page;
  const currentId = useProjects((s) => s.current?.id);
  // Shown only when the project on screen is the one that is open, never over another's page.
  const inWorkspace = 'projectId' in route && route.projectId !== null && route.projectId === currentId;
  return (
    // The navigation is at the bottom on an upright phone, and at the side when height is short or width is plentiful.
    <div className="flex h-dvh flex-col rail:flex-row-reverse">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] rail:pl-0">
        <header className="flex min-h-14 items-center justify-between gap-4 border-b border-line px-4 pt-[env(safe-area-inset-top)] rail:min-h-11">
          <a href={routeHref({ page: 'hub' })} className="flex min-h-11 items-center gap-2 text-lg font-semibold">
            <Icon name="hub" className="size-6 text-gold" />
            CircuitForge
          </a>
          <SaveStatus />
        </header>
        <StorageWarning />
        <SaveProblem />
        <EditProblem />
        <RecoveredWork />
        {inWorkspace && (
          <WorkspaceBar place={route.page === 'studio' ? route.studio : route.page === 'revisions' || route.page === 'rules' ? route.page : 'overview'} />
        )}
        {/* `relative` keeps visually hidden inputs inside this scroller; otherwise they stretch the document. */}
        <main ref={main} className="relative min-h-0 flex-1 overflow-y-auto rail:pb-[env(safe-area-inset-bottom)]">
          <Screen route={route} />
        </main>
      </div>
      <nav
        aria-label="Main"
        className="flex border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] rail:flex-col rail:overflow-y-auto rail:border-t-0 rail:border-r rail:pt-[env(safe-area-inset-top)] rail:pl-[env(safe-area-inset-left)]"
      >
        {TABS.map((tab) => (
          <a
            key={tab.page}
            href={routeHref({ page: tab.page })}
            aria-current={tab.page === activeTab ? 'page' : undefined}
            className="flex min-h-14 flex-1 flex-col items-center justify-center text-sm text-muted aria-[current=page]:text-gold rail:min-h-16 rail:w-20 rail:flex-none"
          >
            <Icon name={tab.page} />
            {tab.label}
          </a>
        ))}
      </nav>
    </div>
  );
}

function Screen({ route }: { route: Route }) {
  const projectId = 'projectId' in route ? route.projectId : null;
  const current = useProjects((s) => s.current);
  const open = useProjects((s) => s.open);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setProblem(null);
    if (!projectId) return;
    let wanted = true;
    open(projectId)
      .then((result) => {
        if (wanted && !result.ok) setProblem(result.error);
      })
      .catch(() => {
        if (wanted) setProblem('This project could not be read from storage.');
      });
    return () => {
      wanted = false;
    };
  }, [projectId, open]);

  if (projectId && current?.id !== projectId) {
    return problem ? (
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-6">
        <p role="alert" className="text-lg">
          {problem}
        </p>
        <p className="text-muted">Nothing has been deleted. You can save its data as a file to keep or send for help.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => navigate({ page: 'projects' })}>See all projects</Button>
          <RescueButton projectId={projectId} />
        </div>
      </div>
    ) : (
      <p className="p-6 text-muted">Opening project…</p>
    );
  }
  switch (route.page) {
    case 'hub':
      return <HubScreen />;
    case 'projects':
      return <ProjectsScreen />;
    case 'preferences':
      return <PreferencesScreen />;
    case 'benchmark':
      return <PerformanceTestScreen />;
    case 'search':
      return <SearchScreen />;
    case 'revisions':
      return current && <RevisionsScreen project={current} />;
    case 'rules':
      return current && <RulesScreen key={current.id} project={current} />;
    case 'project':
      return current && <ProjectScreen key={current.id} project={current} />;
    case 'studio':
      return <StudioScreen studioId={route.studio} project={projectId ? current : null} item={route.item} />;
  }
}

function RescueButton({ projectId }: { projectId: string }) {
  const { saveFile } = useServices();
  const readRaw = useProjects((s) => s.readRaw);
  const [missing, setMissing] = useState(false);
  if (missing) return <p className="text-muted">There is no stored data for this project.</p>;
  return (
    <Button
      onClick={async () => {
        const raw = await readRaw(projectId).catch(() => undefined);
        if (raw === undefined) setMissing(true);
        else await saveFile(`${projectId}-raw-data.json`, JSON.stringify(raw, null, 2)).catch(() => false);
      }}
    >
      Save its raw data
    </Button>
  );
}

function EditProblem() {
  const problem = useProjects((s) => s.editProblem);
  const dismiss = useProjects((s) => s.dismissEditProblem);
  if (!problem) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-3">
      <p className="flex-1">{problem}</p>
      <Button onClick={dismiss}>Close</Button>
    </div>
  );
}

/** Shown only when unsaved work was found and could not safely be put back by itself. */
function RecoveredWork() {
  const found = useProjects((s) => s.recoverable);
  const recover = useProjects((s) => s.recoverAsCopy);
  const discard = useProjects((s) => s.discardRecovered);
  const [problem, setProblem] = useState<string | null>(null);
  return found.map((work) => (
    <div key={work.key} role="alert" className="space-y-2 border-b border-line bg-panel px-4 py-3">
      <p>
        Unsaved work on {work.projectName} was found, from {new Date(work.savedAt).toLocaleString()}. The saved project has
        changed since, so nothing was replaced.
      </p>
      {(problem ?? work.problem) && <p className="text-danger">{problem ?? work.problem}</p>}
      <div className="flex flex-wrap gap-2">
        {!work.problem && (
          <Button
            look="primary"
            onClick={async () => {
              const copy = await recover(work.key).catch(() => null);
              if (copy?.ok) navigate({ page: 'project', projectId: copy.value.id });
              else setProblem(copy ? copy.error : 'It could not be saved. Free some space, then try again.');
            }}
          >
            Open it as a copy
          </Button>
        )}
        <Button onClick={() => discard(work.key)}>Discard it</Button>
      </div>
    </div>
  ));
}

function SaveStatus() {
  const hasProject = useProjects((s) => s.current !== null);
  const state = useProjects((s) => s.saveState);
  if (!hasProject) return null;
  const text = { saved: 'Saved', saving: 'Saving…', conflict: 'Not saved', failed: 'Not saved' }[state];
  return (
    <span role="status" className={`text-sm ${state === 'saved' || state === 'saving' ? 'text-muted' : 'text-danger'}`}>
      {text}
    </span>
  );
}

function StorageWarning() {
  const { storageDurable } = useServices();
  if (storageDurable) return null;
  return (
    <p role="alert" className="bg-warn px-4 py-2 text-ground">
      This browser is blocking storage. Projects are lost when you close the page.
    </p>
  );
}

function SaveProblem() {
  const state = useProjects((s) => s.saveState);
  const problem = useProjects((s) => s.saveProblem);
  const reload = useProjects((s) => s.reload);
  const keepAsCopy = useProjects((s) => s.keepAsCopy);
  const retry = useProjects((s) => s.retrySave);
  if (state === 'conflict') {
    return (
      <div role="alert" className="space-y-2 border-b border-line bg-panel px-4 py-3">
        <p>This project was changed in another tab, so your last edit here was not saved.</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void reload()}>Load the other version</Button>
          <Button
            look="primary"
            onClick={async () => {
              const copy = await keepAsCopy();
              if (copy) navigate({ page: 'project', projectId: copy.id });
            }}
          >
            Keep mine as a copy
          </Button>
        </div>
      </div>
    );
  }
  if (state === 'failed') {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-3">
        <p className="flex-1">Your last edit is not saved. {problem} Keep this page open until it is.</p>
        <Button look="primary" onClick={() => void retry()}>
          Try again
        </Button>
        <Button
          onClick={async () => {
            const copy = await keepAsCopy().catch(() => null);
            if (copy) navigate({ page: 'project', projectId: copy.id });
          }}
        >
          Save as a copy
        </Button>
      </div>
    );
  }
  return null;
}
