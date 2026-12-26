import type { Pin } from '@/shared/components/model';
import type { Point } from '@/shared/core/geometry';
import { padOutline } from '@/shared/pcb/copper';
import type { Footprint, Graphic, Pad, SymbolShape } from '@/shared/shapes/model';

/** Drawings are plain SVG in millimetres. Text from files is only ever text, never markup. */
const MM = 1e6;
const f = (nm: number) => Number((nm / MM).toFixed(4));
const pathOf = (points: readonly Point[]) => points.map((p, i) => `${i ? 'L' : 'M'}${f(p.x)} ${f(p.y)}`).join('');

/** The circle through three points, as an SVG arc. Three points in a line are drawn as a line. */
function arcPath([a, b, c]: readonly Point[]): string {
  if (!a || !b || !c) return '';
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1) return pathOf([a, b, c]);
  const sq = (p: Point) => p.x * p.x + p.y * p.y;
  const center = { x: (sq(a) * (b.y - c.y) + sq(b) * (c.y - a.y) + sq(c) * (a.y - b.y)) / d, y: (sq(a) * (c.x - b.x) + sq(b) * (a.x - c.x) + sq(c) * (b.x - a.x)) / d };
  const radius = Math.hypot(a.x - center.x, a.y - center.y);
  const turn = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const clockwise = turn(a, b, c) > 0;
  const angle = (p: Point) => Math.atan2(p.y - center.y, p.x - center.x);
  const sweep = ((clockwise ? angle(c) - angle(a) : angle(a) - angle(c)) + 4 * Math.PI) % (2 * Math.PI);
  return `M${f(a.x)} ${f(a.y)}A${f(radius)} ${f(radius)} 0 ${sweep > Math.PI ? 1 : 0} ${clockwise ? 1 : 0} ${f(c.x)} ${f(c.y)}`;
}

function Mark({ g, color, pen, body }: { g: Graphic; color: string; pen: number; body?: string }) {
  const look = { stroke: color, strokeWidth: g.stroke ? f(g.stroke) : pen, fill: g.fill === 'ink' ? color : g.fill === 'body' ? (body ?? 'none') : 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  const [a, b] = g.points;
  if (!a) return null;
  switch (g.kind) {
    case 'rect':
      return b ? <rect x={f(Math.min(a.x, b.x))} y={f(Math.min(a.y, b.y))} width={f(Math.abs(b.x - a.x))} height={f(Math.abs(b.y - a.y))} {...look} /> : null;
    case 'circle':
      return <circle cx={f(a.x)} cy={f(a.y)} r={f(g.radius ?? 0)} {...look} />;
    case 'arc':
      return <path d={arcPath(g.points)} {...look} />;
    case 'line':
    case 'polyline':
      return <path d={pathOf(g.points)} {...look} />;
    case 'text':
      return (
        <text x={f(a.x)} y={f(a.y)} fontSize={f(g.size ?? MM)} fill={color} textAnchor="middle" dominantBaseline="central" transform={g.rotation ? `rotate(${-g.rotation} ${f(a.x)} ${f(a.y)})` : undefined}>
          {g.text}
        </text>
      );
  }
}

const bounds = (points: readonly Point[], margin: number) => {
  const xs = points.map((p) => p.x / MM);
  const ys = points.map((p) => p.y / MM);
  const [x, y] = [Math.min(...xs, 0) - margin, Math.min(...ys, 0) - margin];
  return { x, y, w: Math.max(...xs, 0) + margin - x, h: Math.max(...ys, 0) + margin - y };
};
/** Every point a drawing reaches, circles included. */
const reach = (graphics: readonly Graphic[]) => graphics.flatMap((g) => (g.radius ? g.points.flatMap((p) => [{ x: p.x - g.radius!, y: p.y - g.radius! }, { x: p.x + g.radius!, y: p.y + g.radius! }]) : g.points));

const INWARD = { left: { x: 1, y: 0 }, right: { x: -1, y: 0 }, top: { x: 0, y: 1 }, bottom: { x: 0, y: -1 } } as const;

/** What a drawing needs to show of one section of a symbol. */
const sectionOf = (symbol: SymbolShape, unit: number) => ({ placed: symbol.pins.filter((p) => p.unit === unit), graphics: (symbol.graphics ?? []).filter((g) => g.unit === undefined || g.unit === unit) });

/** The box round one section, pins included, in millimetres from the symbol's origin. */
export function symbolBox(symbol: SymbolShape, unit = 1, margin = 0): { x: number; y: number; w: number; h: number } {
  const { placed, graphics } = sectionOf(symbol, unit);
  return bounds([...placed.map((p) => p.position), ...reach(graphics)], margin);
}

/** A symbol without a frame of its own, for drawing it on a sheet. */
export function SymbolMarks({ symbol, pins, unit = 1 }: { symbol: SymbolShape; pins: readonly Pin[]; unit?: number }) {
  const known = new Map(pins.map((p) => [p.id, p]));
  const { placed, graphics } = sectionOf(symbol, unit);
  return (
    <>
      {graphics.map((g, i) => (
        <Mark key={i} g={g} color="currentColor" pen={0.2} body="var(--color-raised)" />
      ))}
      {placed.map((p, i) => {
        const pin = known.get(p.pinId);
        const dir = INWARD[p.side];
        const length = f(p.length ?? 0);
        const [x, y] = [f(p.position.x), f(p.position.y)];
        const bubble = pin?.inverted ? 1 : 0;
        const [ex, ey] = [x + dir.x * length, y + dir.y * length];
        const upright = p.side === 'top' || p.side === 'bottom';
        // Pin names inside the body, numbers over the wire, as on a printed schematic.
        const [nx, ny] = [ex + dir.x * 0.7, ey + dir.y * 0.7];
        const [mx, my] = [x + dir.x * length * 0.5, y + dir.y * length * 0.5];
        return (
          <g key={i}>
            <path d={`M${x} ${y}L${ex - dir.x * bubble} ${ey - dir.y * bubble}`} stroke="var(--color-gold)" strokeWidth={0.2} fill="none" />
            {bubble > 0 && <circle cx={ex - dir.x * 0.5} cy={ey - dir.y * 0.5} r={0.5} stroke="var(--color-gold)" strokeWidth={0.2} fill="none" />}
            {pin?.clock && <path d={upright ? `M${ex - 0.6} ${ey}L${ex} ${ey + dir.y}L${ex + 0.6} ${ey}` : `M${ex} ${ey - 0.6}L${ex + dir.x} ${ey}L${ex} ${ey + 0.6}`} stroke="currentColor" strokeWidth={0.2} fill="none" />}
            <circle cx={x} cy={y} r={0.25} fill="var(--color-gold)" />
            {!symbol.hidePinNumbers && length > 0 && (
              <text fontSize={0.95} fill="var(--color-muted)" textAnchor="middle" transform={upright ? `translate(${mx - 0.4} ${my}) rotate(-90)` : `translate(${mx} ${my - 0.4})`}>
                {pin?.number ?? '?'}
              </text>
            )}
            {!symbol.hidePinNames && pin?.name && (
              <text fontSize={1.1} fill="currentColor" dominantBaseline="central" textAnchor={p.side === 'right' || p.side === 'top' ? 'end' : 'start'} transform={upright ? `translate(${nx} ${ny}) rotate(-90)` : `translate(${nx} ${ny})`} style={pin.active === 'low' ? { textDecoration: 'overline' } : undefined}>
                {pin.name}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}

export function SymbolDrawing({ symbol, pins, unit = 1, className = '' }: { symbol: SymbolShape; pins: readonly Pin[]; unit?: number; className?: string }) {
  const box = symbolBox(symbol, unit, 1.6);
  const name = symbol.unitNames?.[unit - 1];
  return (
    <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="img" aria-label={`Symbol ${symbol.name}${name ? `, ${name}` : ''}, ${sectionOf(symbol, unit).placed.length} pins`} className={`block w-full text-ink ${className}`}>
      <SymbolMarks symbol={symbol} pins={pins} unit={unit} />
    </svg>
  );
}

function PadShape({ pad, fill }: { pad: Pad; fill: string }) {
  const { points, radius } = padOutline(pad);
  // The outline grown by its radius: a thick round-jointed stroke does exactly that.
  return <path d={`${pathOf(points)}Z`} fill={fill} stroke={fill} strokeWidth={f(radius * 2)} strokeLinejoin="round" strokeLinecap="round" />;
}

const LAYER_COLOR = { silkscreen: '#eef1f2', fabrication: '#8fa7b3', courtyard: '#d58ae0' } as const;

export function FootprintDrawing({ footprint, className = '' }: { footprint: Footprint; className?: string }) {
  const graphics = (footprint.graphics ?? []).filter((g) => g.kind !== 'text');
  const pads = footprint.pads;
  const box = bounds([...pads.flatMap((p) => { const { points, radius } = padOutline(p); return points.flatMap((q) => [{ x: q.x - radius, y: q.y - radius }, { x: q.x + radius, y: q.y + radius }]); }), ...reach(graphics)], 0.5);
  const pen = Math.max(box.w, box.h) / 300;
  return (
    <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} role="img" aria-label={`Footprint ${footprint.name}, ${pads.length} pads`} className={`board block w-full bg-mask ${className}`}>
      {pads.map((pad) => (
        <g key={pad.id}>
          <PadShape pad={pad} fill={pad.plated === false ? '#5b6a64' : pad.copper === false ? '#7d8c86' : '#e2b966'} />
          {pad.drill !== undefined && (
            <ellipse cx={f(pad.position.x)} cy={f(pad.position.y)} rx={f(pad.drill / 2)} ry={f((pad.drillHeight ?? pad.drill) / 2)} fill="#121415" transform={`rotate(${-pad.rotation} ${f(pad.position.x)} ${f(pad.position.y)}) translate(${f(pad.drillOffset?.x ?? 0)} ${f(pad.drillOffset?.y ?? 0)})`} />
          )}
        </g>
      ))}
      {graphics.map((g, i) => (
        <Mark key={i} g={g} color={LAYER_COLOR[g.layer ?? 'fabrication']} pen={pen} />
      ))}
      {pads.length <= 300 &&
        pads.map((pad) => {
          const [w, h] = [Math.max(f(pad.width), 0.01), Math.max(f(pad.height), 0.01)];
          const size = Math.min(w / Math.max(1, pad.number.length * 0.62), h) * 0.75;
          return pad.number ? (
            <text key={pad.id} x={f(pad.position.x)} y={f(pad.position.y)} fontSize={size} fill={pad.drill ? '#eef1f2' : '#121415'} textAnchor="middle" dominantBaseline="central">
              {pad.number}
            </text>
          ) : null;
        })}
    </svg>
  );
}
