import { Component, lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { formatLength, type LengthUnit, mm } from '@/shared/core/units';
import type { Point } from '@/shared/core/geometry';
import { useFocus } from '@/shared/navigation/focus';
import type { ProjectDocument } from '@/shared/project/model';
import { useServices, useSettings } from '@/shared/services/context';
import { preference } from '@/shared/settings/model';
import type { StudioProps } from '@/shared/studio/contract';
import { BoardReview } from '@/shared/ui/BoardReview';
import { ChecksPanel } from '@/shared/ui/ChecksPanel';
import { Button, Section, Select } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { LessonCard } from '@/shared/ui/LessonCard';
import { ToolButton, UndoButtons } from '@/shared/ui/tools';
import { BoardTab } from './BoardTab';
import type { Target } from './boardScene';
import { createRunner } from '@/shared/ui/runner';
import { createPlacementEdit, type PlacementEdit } from './edits';
import { Inspector } from './Inspector';
import { LayersTab } from './LayersTab';
import type { ModelState } from './models';
import { PartsTab } from './PartsTab';
import { type BoardLook, type BoardTab as Tab, DEFAULT_LOOK, isXray, solid, useSession, viewOf, xray } from './state';
import type { CameraPreset } from './View3D';

/** Three.js arrives with the first look at a board, never with the app. */
const loadView = () => import('./View3D');
let View3D = lazy(loadView);

const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'selected', label: 'Inspect' },
  { id: 'parts', label: 'Parts' },
  { id: 'layers', label: 'Layers' },
  { id: 'board', label: 'Board' },
  { id: 'checks', label: 'Checks' },
];
const VIEWS: readonly { preset: CameraPreset; label: string; short?: string }[] = [
  { preset: 'top', label: 'Top' },
  { preset: 'bottom', label: 'Bottom' },
  { preset: 'isometric', label: 'Isometric', short: 'Iso' },
  { preset: 'front', label: 'Front' },
  { preset: 'fit', label: 'Fit board', short: 'Fit' },
];

export default function Studio({ project, api }: StudioProps) {
  return project ? <Board key={project.id} project={project} api={api} /> : null;
}

function Board({ project, api }: { project: ProjectDocument; api: StudioProps['api'] }) {
  const session = useSession();
  const look = session.projectId === project.id ? session.look : DEFAULT_LOOK;
  const set = (change: Partial<BoardLook>) => session.set(project.id, change);
  const appUnits = useSettings((s) => s.settings.units);
  const units: LengthUnit = project.settings.units ?? appUnits;
  const [said, setSaid] = useState<{ problem?: string; notices?: string[] } | null>(null);
  const [models, setModels] = useState<Readonly<Record<string, ModelState>>>({});
  const [dragged, setDragged] = useState<Point | null>(null);
  const run = useMemo(() => createRunner(api, setSaid), [api]);
  const edit = useMemo(() => createPlacementEdit(run, () => undefined), [run]);

  // A finding asked for a spot, here or from another screen.
  const top = useRef<HTMLDivElement>(null);
  const [mark, setMark] = useState<Point | null>(null);
  const { wanted, take } = useFocus();
  const setLook = session.set;
  const { layers } = project.pcb;
  useEffect(() => {
    const focus = wanted && take(project.id, 'board');
    if (focus?.place.view !== 'board') return;
    const { at, layerId, componentId } = focus.place;
    const coppers = layers.filter((l) => l.kind === 'copper');
    const buried = layerId !== undefined && coppers.slice(1, -1).some((l) => l.id === layerId);
    const below = layerId !== undefined && layerId === coppers.at(-1)?.id;
    setLook(project.id, { ...(buried ? xray(layers) : solid()), tab: 'checks', selected: componentId ?? null, holeId: null, netId: focus.netId, camera: { preset: below ? 'bottom' : 'top', spot: at } });
    setMark(at);
    top.current?.scrollIntoView({ block: 'nearest' });
  }, [wanted, take, project.id, layers, setLook]);

  // Undo, or another tab, can remove what was selected.
  const selected = project.components.some((c) => c.id === look.selected) ? look.selected : null;
  const placement = project.pcb.footprints.find((f) => f.componentId === selected);
  const netId = project.connectivity.nets.some((n) => n.id === look.netId) ? look.netId : null;
  const pick = (target: Target | null) => {
    setMark(null);
    if (target?.kind === 'part') set({ selected: target.componentId, tab: 'selected', holeId: null });
    else if (target?.kind === 'hole') set({ holeId: target.holeId, tab: 'board', selected: null });
    else if (target?.kind === 'net') set({ netId: target.netId === netId ? null : target.netId });
    else set({ selected: null, netId: null });
  };
  const view = useMemo(() => viewOf({ ...look, netId }), [look, netId]);
  const inside = isXray(look) || look.exploded > 0 || look.solo !== null;

  return (
    <div className="mx-auto max-w-6xl rail:grid rail:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] rail:items-start">
      <div ref={top} className={look.wide ? 'fixed inset-0 z-40 flex flex-col bg-ground pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]' : 'top-0 z-20 bg-ground rail:sticky [@media(min-height:44rem)]:sticky'}>
        <div className={`board relative overflow-hidden bg-ground ${look.wide ? 'min-h-0 flex-1' : 'h-[38dvh] min-h-56 rail:h-[calc(100dvh-10.5rem)] rail:min-h-44'}`}>
          <Viewer
            fallback={<NoPicture project={project} />}
            project={project}
            api={api}
            view={view}
            selected={selected}
            grid={look.grid}
            cut={look.cut}
            camera={look.camera}
            mark={mark}
            onPick={pick}
            onMove={(componentId, position) => {
              const moved = project.pcb.footprints.find((f) => f.componentId === componentId);
              return moved ? edit.update(moved, { position }) : false;
            }}
            onTurn={(componentId, degrees) => {
              const turned = project.pcb.footprints.find((f) => f.componentId === componentId);
              if (turned) edit.update(turned, { rotation: turned.rotation + degrees });
            }}
            onDrag={setDragged}
            onModels={setModels}
          />
          <p aria-live="polite" className="pointer-events-none absolute top-2 left-2 rounded bg-black/65 px-2 text-sm empty:hidden">
            {[
              selected && nameOf(project, selected) + (dragged ? ` ${formatLength(dragged.x, units)}, ${formatLength(dragged.y, units)}` : ''),
              netId && `Net ${project.connectivity.nets.find((n) => n.id === netId)?.name}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="absolute top-2 right-2 flex gap-1 rounded-md bg-black/55">
            <UndoButtons api={api} />
            <ToolButton pressed={look.wide} label={look.wide ? 'Leave full view' : 'Full view'} onClick={() => set({ wide: !look.wide })}>
              <Icon name={look.wide ? 'close' : 'expand'} />
            </ToolButton>
          </div>
          {placement && <QuickEdit placement={placement} edit={edit} />}
        </div>
        <div role="toolbar" aria-label="View" className="flex items-center overflow-x-auto border-b border-line bg-panel px-1">
          {VIEWS.map(({ preset, label, short }) => (
            <ToolButton key={preset} label={label} onClick={() => set({ camera: { preset } })}>
              {short ?? label}
            </ToolButton>
          ))}
          <ToolButton pressed={inside} onClick={() => set(inside ? solid() : xray(project.pcb.layers))}>
            X-ray
          </ToolButton>
        </div>
      </div>
      <div className="min-w-0 px-4 pb-8">
        <div role="tablist" aria-label="Board tools" className="sticky top-0 z-10 -mx-4 flex overflow-x-auto border-b border-line bg-ground px-2 [@media(min-height:44rem)]:top-[calc(max(38dvh,14rem)+2.75rem)] rail:top-0">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`board-tab-${tab.id}`}
              aria-selected={look.tab === tab.id}
              aria-controls="board-panel"
              onClick={() => set({ tab: tab.id })}
              className="min-h-12 shrink-0 border-b-2 border-transparent px-3 text-muted aria-selected:border-gold aria-selected:text-ink"
            >
              {tab.label}
            </button>
          ))}
        </div>
        {said?.problem && (
          <p role="alert" className="mt-4 text-danger">
            {said.problem}
          </p>
        )}
        {said?.notices?.map((note) => (
          <p key={note} role="status" className="mt-4 text-warn">
            {note}
          </p>
        ))}
        <div role="tabpanel" id="board-panel" aria-labelledby={`board-tab-${look.tab}`} className="pt-4">
          {look.tab === 'selected' &&
            (selected ? (
              <Inspector api={api} project={project} componentId={selected} units={units} edit={edit} model={models[selected]} netId={netId} onNet={(id) => set({ netId: id })} />
            ) : (
              <p className="text-muted">Tap a part on the board, or choose one under Parts.</p>
            ))}
          {look.tab === 'parts' && (
            <>
              <LessonCard place="board3d" lessonId="studio:board3d" />
              <PartsTab api={api} project={project} run={run} selected={selected} onSelect={(id) => set({ selected: id, holeId: null })} />
              <Section title="Moving parts">
                <Select label="Snap to" value={String(look.grid)} options={GRIDS.map((g) => ({ value: String(g), label: g ? formatLength(g, units) : 'Nothing' }))} onChange={(g) => set({ grid: Number(g) })} />
                <p className="mt-2 text-sm text-muted">Tap a part to select it, then drag it. Drag anywhere else to turn the board, pinch to zoom, and use two fingers to slide it.</p>
              </Section>
            </>
          )}
          {look.tab === 'layers' && <LayersTab project={project} look={look} units={units} set={set} setLayer={(id, change) => session.setLayer(project.id, id, change)} />}
          {look.tab === 'parts' && (project.pcb.synced || project.schematic.sheets.some((s) => s.symbols.length > 0)) && (
            <Section title="From the schematic">
              <BoardReview project={project} api={api} say={setSaid} onPlaced={(id) => set({ selected: id, holeId: null })} />
            </Section>
          )}
          {look.tab === 'board' && <BoardTab project={project} run={run} units={units} holeId={look.holeId} onHole={(holeId) => set({ holeId })} />}
          {look.tab === 'checks' && <Checks project={project} />}
        </div>
      </div>
    </div>
  );
}

const GRIDS = [0, mm(0.1), mm(0.25), mm(0.5), mm(1), mm(1.27), mm(2.54)];
const nameOf = (project: ProjectDocument, componentId: string | null) => project.components.find((c) => c.id === componentId)?.reference ?? '';

/** The limits come first: nothing below should be taken for a cleared layout. */
function Checks({ project }: { project: ProjectDocument }) {
  return (
    <div>
      <p data-testid="layout-limits" className="mb-4 rounded-md bg-panel p-3 text-warn">
        Not checked yet: the gaps inside copper areas, because their fill is only a preview; cut-outs inside the board; and heights. Look for these yourself.
      </p>
      <ChecksPanel project={project} place="board3d" />
    </div>
  );
}

/** Kept on the picture, so it is there in the full view too. */
function QuickEdit({ placement, edit }: { placement: ProjectDocument['pcb']['footprints'][number]; edit: PlacementEdit }) {
  const button = 'min-h-11 rounded-md bg-black/65 px-3 hover:bg-raised disabled:opacity-40';
  return (
    <div className="absolute right-2 bottom-2 left-2 flex flex-wrap justify-end gap-2">
      <button type="button" className={button} disabled={placement.locked} aria-label="Turn 90 degrees left" onClick={() => edit.update(placement, { rotation: placement.rotation + 90 })}>
        ⟲ 90°
      </button>
      <button type="button" className={button} disabled={placement.locked} aria-label="Turn 90 degrees right" onClick={() => edit.update(placement, { rotation: placement.rotation - 90 })}>
        ⟳ 90°
      </button>
      <button type="button" className={button} disabled={placement.locked} onClick={() => edit.update(placement, { side: placement.side === 'front' ? 'back' : 'front' })}>
        Flip side
      </button>
    </div>
  );
}

// ── The picture, and what happens without one ─────────────────────────────

type ViewerProps = Omit<Parameters<typeof import('./View3D').default>[0], 'resources' | 'quality' | 'sharpest' | 'eased' | 'paused' | 'still' | 'onLost' | 'onRestored' | 'onReady'> & { fallback: ReactNode };

/**
 * Rules out browsers that have never heard of WebGL 2. One that has may still
 * refuse, and only asking tells. The renderer asks for itself, because a trial
 * context would cost a phone about a second and one of the few it allows.
 */
const knowsWebGl = () => 'WebGL2RenderingContext' in window;

function useStill(): boolean {
  const motion = useSettings((s) => preference(s.settings, 'motion'));
  const query = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)'), []);
  const system = useSyncExternalStore(
    (change) => {
      query.addEventListener('change', change);
      return () => query.removeEventListener('change', change);
    },
    () => query.matches,
  );
  return motion === 'reduced' || system;
}

function Viewer({ fallback, ...props }: ViewerProps) {
  const { resources, offline } = useServices();
  const { renderQuality: asked, maxPixelRatio, renderEased } = useSyncExternalStore(resources.subscribe, resources.budget);
  // A hidden page keeps the quality it had, or coming back would start the picture again.
  const [quality, setQuality] = useState<'full' | 'reduced'>(asked === 'full' ? 'full' : 'reduced');
  useEffect(() => {
    if (asked !== 'paused') setQuality(asked);
  }, [asked]);
  const still = useStill() || quality === 'reduced';
  const [lost, setLost] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const again = () => {
    View3D = lazy(loadView);
    setLost(false);
    setAttempt((n) => n + 1);
  };
  if (!knowsWebGl()) return <Unavailable fallback={fallback} />;
  return (
    <ViewerBoundary
      key={attempt}
      onRetry={again}
      fallback={fallback}
    >
      <Suspense
        fallback={
          <p role="status" className="grid h-full place-items-center p-4 text-center text-muted">
            Getting the 3D view ready…
          </p>
        }
      >
        <View3D {...props} resources={resources} quality={quality} sharpest={maxPixelRatio} eased={renderEased} paused={asked === 'paused'} still={still} onLost={() => setLost(true)} onRestored={again} onReady={offline.keep3d} />
      </Suspense>
      {lost && (
        <div role="alert" className="absolute inset-0 grid place-items-center bg-ground/95 p-4 text-center">
          <div className="space-y-3">
            <p>The phone took back the memory for the 3D view. Nothing in your project was lost.</p>
            <Button look="primary" onClick={again}>
              Start the 3D view again
            </Button>
          </div>
        </div>
      )}
    </ViewerBoundary>
  );
}

class ViewerBoundary extends Component<{ children: ReactNode; onRetry: () => void; fallback: ReactNode }, { problem: 'load' | 'refused' | 'crash' | null }> {
  override state: { problem: 'load' | 'refused' | 'crash' | null } = { problem: null };
  static getDerivedStateFromError(error: unknown) {
    if (error instanceof Error && /webgl/i.test(error.message)) return { problem: 'refused' as const };
    // Browsers word a failed download differently, but always as a TypeError about the module.
    return { problem: error instanceof TypeError && /import|module|fetch/i.test(error.message) ? ('load' as const) : ('crash' as const) };
  }
  override render() {
    const { problem } = this.state;
    if (!problem) return this.props.children;
    if (problem === 'refused') return <Unavailable fallback={this.props.fallback} onRetry={this.props.onRetry} />;
    return (
      <Stopped title={problem === 'load' ? 'The 3D view is not downloaded yet' : 'The 3D view stopped'} fallback={this.props.fallback} onRetry={this.props.onRetry}>
        {problem === 'load' ? 'It downloads the first time you open a board, then works offline. Connect and try again. Every tool below works without it.' : 'Your project was not changed by this. Every tool below still works.'}
      </Stopped>
    );
  }
}

/** Also reached when too many tabs hold a 3D view, so trying again can help. */
function Unavailable({ fallback, onRetry }: { fallback: ReactNode; onRetry?: () => void }) {
  return (
    <Stopped title="3D is not available in this browser" fallback={fallback} onRetry={onRetry}>
      The board is still here, and every tool below still works.
    </Stopped>
  );
}

function Stopped({ title, children, fallback, onRetry }: { title: string; children: ReactNode; fallback: ReactNode; onRetry?: () => void }) {
  return (
    <div data-testid="no-3d" className="flex h-full flex-col gap-2 overflow-y-auto p-3">
      <p role="alert" className="font-semibold">
        {title}
      </p>
      <p className="text-sm text-muted">{children}</p>
      {onRetry && (
        <div>
          <Button onClick={onRetry}>Try again</Button>
        </div>
      )}
      <div className="min-h-40 flex-1">{fallback}</div>
    </div>
  );
}

/** A flat outline drawing for when there is no 3D: enough to see what is where. */
function NoPicture({ project }: { project: ProjectDocument }) {
  const { outline, footprints } = project.pcb;
  const points = [...outline, ...footprints.map((f) => f.position)];
  if (!points.length) return <p className="text-muted">Nothing is on the board yet.</p>;
  const [xs, ys] = [points.map((p) => p.x / 1e6), points.map((p) => p.y / 1e6)];
  const [x, y] = [Math.min(...xs) - 2, Math.min(...ys) - 2];
  const [w, h] = [Math.max(...xs) + 2 - x, Math.max(...ys) + 2 - y];
  return (
    <svg viewBox={`${x} ${y} ${w} ${h}`} role="img" aria-label={`Flat view of the board with ${footprints.length} parts`} className="size-full">
      <polygon points={outline.map((p) => `${p.x / 1e6},${p.y / 1e6}`).join(' ')} fill="var(--color-mask)" stroke="var(--color-trace)" strokeWidth={w / 200} />
      {footprints.map((f) => (
        <text key={f.id} x={f.position.x / 1e6} y={f.position.y / 1e6} fontSize={w / 24} textAnchor="middle" dominantBaseline="middle" fill="#eef1f2">
          {nameOf(project, f.componentId)}
        </text>
      ))}
    </svg>
  );
}
