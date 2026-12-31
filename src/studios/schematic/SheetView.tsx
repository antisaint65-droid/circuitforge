import { type KeyboardEvent, memo, type PointerEvent, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import type { ComponentDefinition, ComponentInstance } from '@/shared/components/model';
import type { Point } from '@/shared/core/geometry';
import { mm } from '@/shared/core/units';
import type { WireTarget } from '@/shared/engineering/schematicCommands';
import type { Box } from '@/shared/pcb/board';
import type { ProjectDocument } from '@/shared/project/model';
import { moveDrawing, portSpots, sheetIndex, snap, turnedShape } from '@/shared/schematic/geometry';
import { nodeOf, pinKey, endsOf } from '@/shared/schematic/graph';
import type { PlacedSymbol, PowerSymbol, SchematicSheet } from '@/shared/schematic/model';
import type { SymbolShape } from '@/shared/shapes/model';
import { symbolBox, SymbolMarks } from '@/shared/ui/drawings';
import { boxesOn, extentOf, type Joint, jointsOn, LABEL_WAY, labelBox, targetAt, type Thing, thingAt } from './sheetItems';
import type { SchematicLook, Viewport } from './state';

export interface Tap {
  /** Where on the sheet, not snapped to anything. */
  at: Point;
  thing: Thing | null;
  joint: { target: WireTarget; position: Point; out?: Point; netId: string | null } | null;
}
export interface SheetHandle {
  fit(): void;
  zoom(by: number): void;
  /** The middle of what is on screen, in sheet units. */
  middle(): Point;
  /** Brings a place on the sheet into view when it is out of sight. */
  reveal(at: Point): void;
}

const MM = 1e6;
const f = (nm: number) => Number((nm / MM).toFixed(3));
const pathOf = (points: readonly Point[]) => points.map((p, i) => `${i ? 'L' : 'M'}${f(p.x)} ${f(p.y)}`).join('');
/** Half of a comfortable touch target, in pixels. */
const REACH = 22;
const BUTTONS = 52;
const [MIN_SCALE, MAX_SCALE] = [0.4, 60];
const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

/**
 * The sheet itself. One finger slides the paper, or moves what is selected;
 * two fingers zoom. It decides nothing: taps and moves are only reported.
 */
export function SheetView(props: {
  ref: Ref<SheetHandle>;
  project: ProjectDocument;
  sheet: SchematicSheet;
  look: Pick<SchematicLook, 'tool' | 'selected' | 'netId' | 'wire'>;
  view: Viewport | undefined;
  /** A spot to go to and ring. A new object each time, so the same one can be asked for twice. */
  mark: { at: Point } | null;
  onView: (view: Viewport) => void;
  onTap: (tap: Tap) => void;
  onMove: (by: Point) => void;
  onKey: (key: 'delete' | 'escape' | 'turn') => void;
}) {
  const { project, sheet, look, onView, onTap, onMove, onKey } = props;
  const svg = useRef<SVGSVGElement>(null);
  const view = useRef<Viewport | null>(props.view ?? null);
  const [by, setBy] = useState<Point | null>(null);
  const selected = useMemo(() => new Set(look.selected), [look.selected]);
  const drawn = useMemo(() => (by ? { ...project, schematic: moveDrawing(project, sheet.id, selected, by) } : project), [project, sheet.id, selected, by]);
  const shown = drawn.schematic.sheets.find((s) => s.id === sheet.id) ?? sheet;
  const joints = useMemo(() => jointsOn(project, sheet), [project, sheet]);
  const boxes = useMemo(() => boxesOn(project, sheet), [project, sheet]);

  const apply = useCallback(() => {
    const el = svg.current;
    const v = view.current;
    if (!el || !v) return;
    const { clientWidth: w, clientHeight: h } = el;
    el.setAttribute('viewBox', `${v.x} ${v.y} ${w / v.scale} ${h / v.scale}`);
    el.toggleAttribute('data-far', v.scale < 3);
  }, []);
  const fit = useCallback(() => {
    const el = svg.current;
    if (!el?.clientWidth) return;
    const box: Box = extentOf(project, sheet) ?? { minX: mm(-40), maxX: mm(40), minY: mm(-25), maxY: mm(25) };
    const [w, h] = [(box.maxX - box.minX) / MM + 8, (box.maxY - box.minY) / MM + 6];
    // Clear of the buttons that lie over the top and bottom edges.
    const room = el.clientHeight - BUTTONS * 2;
    const scale = clampScale(Math.min(el.clientWidth / w, room / h, 9));
    view.current = { scale, x: (box.minX + box.maxX) / 2 / MM - el.clientWidth / scale / 2, y: (box.minY + box.maxY) / 2 / MM - el.clientHeight / scale / 2 };
    apply();
    onView(view.current);
  }, [project, sheet, apply, onView]);
  const zoomAt = (px: number, py: number, factor: number) => {
    const v = view.current;
    if (!v) return;
    const scale = clampScale(v.scale * factor);
    view.current = { scale, x: v.x + px / v.scale - px / scale, y: v.y + py / v.scale - py / scale };
    apply();
  };

  const { mark } = props;
  const goTo = useRef<Point | null>(null);
  const goThere = () => {
    const el = svg.current;
    const v = view.current;
    if (!goTo.current || !el?.clientWidth || !v) return;
    const { x, y } = goTo.current;
    goTo.current = null;
    // Close enough to read, without zooming out from where the person already was.
    const scale = Math.max(v.scale, 5);
    view.current = { scale, x: x / MM - el.clientWidth / scale / 2, y: y / MM - el.clientHeight / scale / 2 };
    apply();
    onView(view.current);
  };
  // Reached through a ref: it reports the view, and that report must not start it again.
  const goNow = useRef(goThere);
  goNow.current = goThere;

  // A sheet seen before comes back the way it was left. A new one is fitted once it has a size.
  const fitNow = useRef(fit);
  fitNow.current = fit;
  useLayoutEffect(() => {
    view.current = props.view ?? null;
    if (view.current) apply();
    else fitNow.current();
    const watch = new ResizeObserver(() => {
      if (view.current) apply();
      else fitNow.current();
      goNow.current();
    });
    if (svg.current) watch.observe(svg.current);
    return () => watch.disconnect();
    // Only another sheet starts over; the view itself is reported through onView.
  }, [sheet.id, apply]);
  useEffect(() => {
    goTo.current = mark?.at ?? null;
    goNow.current();
  }, [mark, sheet.id]);

  const toSheet = (e: { clientX: number; clientY: number }): Point => {
    const box = svg.current!.getBoundingClientRect();
    const v = view.current!;
    return { x: Math.round((v.x + (e.clientX - box.left) / v.scale) * MM), y: Math.round((v.y + (e.clientY - box.top) / v.scale) * MM) };
  };
  useImperativeHandle(props.ref, () => ({
    fit,
    zoom(factor) {
      const el = svg.current;
      if (!el || !view.current) return;
      zoomAt(el.clientWidth / 2, el.clientHeight / 2, factor);
      onView(view.current);
    },
    middle() {
      const el = svg.current;
      const v = view.current;
      return el && v ? { x: Math.round((v.x + el.clientWidth / v.scale / 2) * MM), y: Math.round((v.y + el.clientHeight / v.scale / 2) * MM) } : { x: 0, y: 0 };
    },
    reveal(at) {
      const el = svg.current;
      const v = view.current;
      if (!el || !v) return;
      const [px, py] = [(at.x / MM - v.x) * v.scale, (at.y / MM - v.y) * v.scale];
      if (px > 40 && py > 50 && px < el.clientWidth - 40 && py < el.clientHeight - 60) return;
      view.current = { ...v, x: at.x / MM - el.clientWidth / v.scale / 2, y: at.y / MM - el.clientHeight / v.scale / 2 };
      apply();
      onView(view.current);
    },
  }));

  // ── Fingers ──
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ mode: 'tap' | 'pan' | 'move' | 'pinch'; start: { x: number; y: number }; grab: Point; onSelected: boolean } | null>(null);
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !view.current) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.current!.setPointerCapture(e.pointerId);
    if (fingers.current.size > 1) {
      setBy(null);
      if (gesture.current) gesture.current.mode = 'pinch';
      return;
    }
    const grab = toSheet(e);
    const reach = (REACH / view.current.scale) * MM;
    const hit = look.tool === 'select' ? thingAt(sheet, boxes, grab, reach) : null;
    gesture.current = { mode: 'tap', start: { x: e.clientX, y: e.clientY }, grab, onSelected: hit !== null && selected.has(hit.id) && hit.kind !== 'wire' };
  };
  const move = (e: PointerEvent) => {
    const g = gesture.current;
    const last = fingers.current.get(e.pointerId);
    if (!g || !last || !view.current) return;
    const now = { x: e.clientX, y: e.clientY };
    if (g.mode === 'pinch' && fingers.current.size >= 2) {
      const other = [...fingers.current].find(([id]) => id !== e.pointerId)![1];
      const box = svg.current!.getBoundingClientRect();
      const [wide, before] = [Math.hypot(now.x - other.x, now.y - other.y), Math.hypot(last.x - other.x, last.y - other.y)];
      const [mid, was] = [{ x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }, { x: (last.x + other.x) / 2, y: (last.y + other.y) / 2 }];
      view.current = { ...view.current, x: view.current.x - (mid.x - was.x) / view.current.scale, y: view.current.y - (mid.y - was.y) / view.current.scale };
      if (before > 0) zoomAt(mid.x - box.left, mid.y - box.top, wide / before);
    } else {
      if (g.mode === 'tap' && Math.hypot(now.x - g.start.x, now.y - g.start.y) > 8) g.mode = g.onSelected ? 'move' : 'pan';
      if (g.mode === 'pan') {
        view.current = { ...view.current, x: view.current.x - (now.x - last.x) / view.current.scale, y: view.current.y - (now.y - last.y) / view.current.scale };
        apply();
      } else if (g.mode === 'move') {
        const at = toSheet(e);
        const next = snap({ x: at.x - g.grab.x, y: at.y - g.grab.y });
        setBy((old) => (old?.x === next.x && old.y === next.y ? old : next));
      }
    }
    fingers.current.set(e.pointerId, now);
  };
  const up = (e: PointerEvent, cancelled = false) => {
    const g = gesture.current;
    if (!fingers.current.delete(e.pointerId) || fingers.current.size) return;
    gesture.current = null;
    const moved = by;
    setBy(null);
    if (!g || !view.current) return;
    if (cancelled) return onView(view.current);
    if (g.mode === 'move') {
      if (moved && (moved.x || moved.y)) onMove(moved);
    } else if (g.mode === 'tap') {
      const reach = (REACH / view.current.scale) * MM;
      onTap({ at: g.grab, thing: thingAt(sheet, boxes, g.grab, reach), joint: targetAt(sheet, joints, g.grab, reach) });
    } else onView(view.current);
  };
  // React listens for wheel passively, which would let the page scroll as well.
  useEffect(() => {
    const el = svg.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * 0.0015));
      if (view.current) onView(view.current);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [onView]);

  const keys = (e: KeyboardEvent) => {
    const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (arrow) {
      if (look.selected.length) onMove({ x: arrow[0] * mm(1.27), y: arrow[1] * mm(1.27) });
      else if (view.current) {
        view.current = { ...view.current, x: view.current.x + (arrow[0] * 40) / view.current.scale, y: view.current.y + (arrow[1] * 40) / view.current.scale };
        apply();
        onView(view.current);
      }
    } else if (e.key === '+' || e.key === '=' || e.key === '-') {
      const el = svg.current!;
      zoomAt(el.clientWidth / 2, el.clientHeight / 2, e.key === '-' ? 0.8 : 1.25);
    } else if (e.key === 'Delete' || e.key === 'Backspace') onKey('delete');
    else if (e.key === 'Escape') onKey('escape');
    else if (e.key === 'r' || e.key === 'R') onKey('turn');
    else return;
    e.preventDefault();
  };

  const nets = useMemo(() => new Map(project.connectivity.nets.map((n) => [n.id, n.name])), [project.connectivity.nets]);
  return (
    <svg
      ref={svg}
      data-testid="sheet"
      tabIndex={0}
      role="application"
      aria-label={`Sheet ${sheet.name}, ${sheet.symbols.length} symbols and ${sheet.wires.length} wires. Arrow keys move, plus and minus zoom. Every edit is also under the drawing.`}
      className="sheet block size-full touch-none select-none"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={(e) => up(e)}
      onPointerCancel={(e) => up(e, true)}
      onKeyDown={keys}
    >
      <Paper />
      <Drawing doc={drawn} sheet={shown} nets={nets} selected={selected} netId={look.netId} />
      <Pins doc={project} sheet={sheet} joints={joints} nets={nets} aiming={look.tool !== 'select'} hidden={by !== null} />
      {mark && <circle data-testid="sheet-mark" cx={f(mark.at.x)} cy={f(mark.at.y)} r={6} fill="none" stroke="var(--color-warn)" strokeWidth={0.6} strokeDasharray="2 1" pointerEvents="none" />}
      {look.wire && (
        <g fill="none" stroke="var(--color-gold-bright)" strokeWidth={0.35}>
          {look.wire.via.length > 0 && <path d={pathOf([look.wire.at, ...look.wire.via])} strokeDasharray="1 0.6" />}
          <circle data-testid="wire-start" cx={f((look.wire.via.at(-1) ?? look.wire.at).x)} cy={f((look.wire.via.at(-1) ?? look.wire.at).y)} r={1.1} />
        </g>
      )}
    </svg>
  );
}

/** Dots to line things up by. They disappear when they would be too close together to help. */
const Paper = memo(function Paper() {
  return (
    <g className="paper">
      <defs>
        <pattern id="sheet-grid" width={2.54} height={2.54} patternUnits="userSpaceOnUse" x={-1.27} y={-1.27}>
          <circle cx={1.27} cy={1.27} r={0.12} fill="var(--color-line)" />
        </pattern>
      </defs>
      <rect x={-5000} y={-5000} width={10000} height={10000} fill="url(#sheet-grid)" />
    </g>
  );
});

function Drawing({ doc, sheet, nets, selected, netId }: { doc: ProjectDocument; sheet: SchematicSheet; nets: ReadonlyMap<string, string>; selected: ReadonlySet<string>; netId: string | null }) {
  const index = sheetIndex(doc);
  const color = (id: string, net: string, usual: string) => (selected.has(id) || net === netId ? 'var(--color-gold-bright)' : usual);
  return (
    <>
      {(sheet.buses ?? []).map((b) => (
        <path key={b.id} d={pathOf(b.points)} fill="none" stroke={selected.has(b.id) ? 'var(--color-gold-bright)' : 'var(--color-note)'} strokeWidth={0.6} strokeLinecap="round" />
      ))}
      {sheet.wires.map((w) => (
        <path key={w.id} data-wire={w.id} d={pathOf(w.points)} fill="none" stroke={color(w.id, w.netId, 'var(--color-trace-ink)')} strokeWidth={selected.has(w.id) ? 0.5 : w.netId === netId ? 0.4 : 0.25} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {(sheet.junctions ?? []).map((j) =>
        j.open ? (
          <rect key={j.id} x={f(j.position.x) - 0.35} y={f(j.position.y) - 0.35} width={0.7} height={0.7} fill="none" stroke={color(j.id, j.netId, 'var(--color-trace-ink)')} strokeWidth={0.15} />
        ) : (
          <circle key={j.id} data-junction={j.id} cx={f(j.position.x)} cy={f(j.position.y)} r={0.5} fill={color(j.id, j.netId, 'var(--color-trace-ink)')} />
        ),
      )}
      {doc.schematic.sheets.map((s) => (s.parentId === sheet.id && s.block ? <Block key={s.id} child={s} nets={nets} selected={selected.has(s.id)} /> : null))}
      {sheet.symbols.map((s) => {
        const component = index.component(s.componentId);
        const definition = index.definition(s.componentId);
        const shape = index.shape(s.componentId);
        return component && definition && shape ? <PartSymbol key={s.id} placed={s} component={component} definition={definition} shape={shape} selected={selected.has(s.id)} /> : null;
      })}
      {(sheet.powers ?? []).map((p) => (
        <Power key={p.id} power={p} name={nets.get(p.netId) ?? '?'} color={color(p.id, p.netId, 'var(--color-gold)')} />
      ))}
      {sheet.labels.map((l) => {
        const way = LABEL_WAY[l.rotation ?? 0] ?? LABEL_WAY[0]!;
        const name = nets.get(l.netId) ?? '?';
        const box = labelBox(l, name);
        const boxed = l.scope !== 'local';
        const backwards = way.x < 0 || way.y > 0;
        return (
          <g key={l.id} data-label={name} transform={`translate(${f(l.position.x)} ${f(l.position.y)})`}>
            {boxed && <rect x={f(box.minX - l.position.x)} y={f(box.minY - l.position.y)} width={f(box.maxX - box.minX)} height={f(box.maxY - box.minY)} rx={0.4} fill="var(--color-ground)" stroke={color(l.id, l.netId, 'var(--color-learn)')} strokeWidth={0.15} />}
            <text fontSize={1.27} fill={color(l.id, l.netId, 'var(--color-learn)')} textAnchor={backwards ? 'end' : 'start'} dominantBaseline={boxed ? 'central' : 'auto'} transform={`${way.y ? 'rotate(-90) ' : ''}translate(${backwards ? -0.4 : 0.4} ${boxed ? 0 : -0.35})`}>
              {name}
            </text>
          </g>
        );
      })}
    </>
  );
}

const PartSymbol = memo(function PartSymbol({ placed, component, definition, shape, selected }: { placed: PlacedSymbol; component: ComponentInstance; definition: ComponentDefinition; shape: SymbolShape; selected: boolean }) {
  const seen = turnedShape(shape, placed);
  const box = symbolBox(seen, placed.unit);
  const units = shape.unitNames?.length ?? Math.max(1, ...shape.pins.map((p) => p.unit));
  const name = component.reference + (units > 1 ? (shape.unitNames?.[placed.unit - 1] ?? String.fromCharCode(64 + placed.unit)) : '');
  const value = component.value || definition.name;
  // Beside the body when pins leave through the top and bottom, or the text would sit on their wires.
  const sides = new Set(seen.pins.filter((p) => p.unit === placed.unit).map((p) => p.side));
  const upright = (sides.has('top') || sides.has('bottom')) && !sides.has('right');
  const crowded = sides.has('right') && (sides.has('top') || sides.has('bottom'));
  const last = Math.max(...seen.pins.filter((p) => p.unit === placed.unit && (p.side === 'top' || p.side === 'bottom')).map((p) => p.position.x / MM));
  const text = crowded ? { x: last + 0.9, y: box.y + 1.1, below: box.y + box.h, anchor: 'start' as const } : upright ? { x: box.x + box.w + 0.6, y: box.y + box.h / 2 - 0.9, below: box.y + box.h / 2 + 0.9, anchor: 'start' as const } : { x: box.x + box.w / 2, y: box.y - 0.7, below: box.y + box.h + 1.7, anchor: 'middle' as const };
  return (
    <g data-part={component.reference} transform={`translate(${f(placed.position.x)} ${f(placed.position.y)})`} opacity={component.doNotPopulate ? 0.5 : undefined}>
      {selected && <rect data-testid="selected-symbol" x={box.x - 0.8} y={box.y - 0.8} width={box.w + 1.6} height={box.h + 1.6} rx={0.6} fill="var(--color-gold)" fillOpacity={0.1} stroke="var(--color-gold-bright)" strokeWidth={0.2} />}
      <SymbolMarks symbol={seen} pins={definition.pins} unit={placed.unit} />
      <text x={text.x} y={text.y} fontSize={1.4} fill="currentColor" textAnchor={text.anchor} dominantBaseline={upright ? 'central' : 'auto'}>
        {name}
      </text>
      <text x={text.x} y={text.below} fontSize={1.2} fill="var(--color-muted)" textAnchor={text.anchor} dominantBaseline={upright ? 'central' : 'auto'}>
        {value}
      </text>
    </g>
  );
});

function Power({ power, name, color }: { power: PowerSymbol; name: string; color: string }) {
  const up = (power.style === 'power') === (power.rotation < 180) ? -1 : 1;
  return (
    <g data-power={name} transform={`translate(${f(power.position.x)} ${f(power.position.y)})`} stroke={color} strokeWidth={0.25} fill="none">
      {power.style === 'power' ? <path d={`M0 0V${up * 1.8}M-1.2 ${up * 1.8}H1.2`} /> : <path d={`M0 0V${up * 1.3}M-1.3 ${up * 1.3}H1.3M-0.8 ${up * 1.8}H0.8M-0.3 ${up * 2.3}H0.3`} />}
      <text y={up * (power.style === 'power' ? 2.9 : 3.5)} fontSize={1.27} fill={color} stroke="none" textAnchor="middle" dominantBaseline="central">
        {name}
      </text>
    </g>
  );
}

function Block({ child, nets, selected }: { child: SchematicSheet; nets: ReadonlyMap<string, string>; selected: boolean }) {
  const { position, width, height } = child.block!;
  return (
    <g data-sheet={child.name}>
      <rect x={f(position.x)} y={f(position.y)} width={f(width)} height={f(height)} fill="var(--color-raised)" fillOpacity={0.6} stroke={selected ? 'var(--color-gold-bright)' : 'var(--color-learn)'} strokeWidth={selected ? 0.4 : 0.25} />
      <text x={f(position.x)} y={f(position.y) - 0.7} fontSize={1.4} fill="currentColor">
        {child.name}
      </text>
      {portSpots(child).map((p) => (
        <g key={p.id} transform={`translate(${f(p.position.x)} ${f(p.position.y)})`}>
          <path d="M0 -0.6L1 0L0 0.6Z" fill="var(--color-learn)" transform={`rotate(${{ left: 0, top: 90, right: 180, bottom: 270 }[p.side]})`} />
          <text transform={p.out.y ? 'rotate(-90)' : undefined} x={p.side === 'left' || p.side === 'bottom' ? 1.5 : -1.5} fontSize={1.2} fill="currentColor" textAnchor={p.side === 'left' || p.side === 'bottom' ? 'start' : 'end'} dominantBaseline="central">
            {nets.get(p.netId) ?? '?'}
          </text>
        </g>
      ))}
    </g>
  );
}

/** What each pin still needs: a hollow ring when it is open, a cross when that is meant, its net's name when no wire shows it. */
const Pins = memo(function Pins({ doc, sheet, joints, nets, aiming, hidden }: { doc: ProjectDocument; sheet: SchematicSheet; joints: readonly Joint[]; nets: ReadonlyMap<string, string>; aiming: boolean; hidden: boolean }) {
  const wired = useMemo(() => new Set(doc.schematic.sheets.flatMap((s) => s.wires.flatMap((w) => endsOf(w).flatMap((e) => nodeOf(s, e) ?? [])))), [doc.schematic]);
  if (hidden) return null;
  const index = sheetIndex(doc);
  const component = new Map(sheet.symbols.map((s) => [s.id, s.componentId]));
  const nameOf = (end: Joint['end']) => {
    const id = component.get(end.id) ?? '';
    return `${index.component(id)?.reference}.${index.definition(id)?.pins.find((p) => p.id === end.pinId)?.number}`;
  };
  const crossed = new Set((sheet.noConnects ?? []).map((m) => `${m.symbolId}/${m.pinId}`));
  return (
    <g fill="none" strokeWidth={0.2}>
      {joints.map((j) => {
        const [x, y] = [f(j.position.x), f(j.position.y)];
        const key = `${j.end.kind}/${j.end.id}/${j.end.pinId ?? ''}`;
        if (j.end.kind !== 'pin') return aiming ? <circle key={key} cx={x} cy={y} r={0.8} stroke="var(--color-gold)" strokeOpacity={0.7} /> : null;
        if (crossed.has(`${j.end.id}/${j.end.pinId}`)) return <path key={key} data-testid="no-connect" d={`M${x - 0.7} ${y - 0.7}l1.4 1.4M${x + 0.7} ${y - 0.7}l-1.4 1.4`} stroke="var(--color-note)" strokeWidth={0.25} />;
        const open = j.netId === null;
        const undrawn = !open && !wired.has(pinKey(component.get(j.end.id)!, j.end.pinId!));
        const out = j.out ?? { x: 1, y: 0 };
        return (
          <g key={key} data-pin={nameOf(j.end)} data-at={`${x} ${y}`} data-net={open ? undefined : nets.get(j.netId!)}>
            {(open || aiming) && <circle data-open={open || undefined} cx={x} cy={y} r={aiming ? 0.8 : 0.5} stroke={open ? 'var(--color-danger)' : 'var(--color-gold)'} strokeOpacity={0.8} />}
            {undrawn && (
              <text x={x + out.x * 0.7} y={y + (out.y ? out.y * 1.2 : 0)} fontSize={1.1} fontStyle="italic" fill="var(--color-note)" textAnchor={out.x < 0 ? 'end' : out.x > 0 ? 'start' : 'middle'} dominantBaseline="central">
                {nets.get(j.netId!)}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
});
