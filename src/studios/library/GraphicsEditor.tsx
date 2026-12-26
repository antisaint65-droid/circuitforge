import { useState } from 'react';
import { mm } from '@/shared/core/units';
import type { Graphic } from '@/shared/shapes/model';
import { Button, Dialog, Select, TextField } from '@/shared/ui/controls';
import { MmField } from './fields';
import { CARD, Check } from './pieces';
import { clean } from './pins';

const NAMES: Record<Graphic['kind'], string> = { line: 'Line', rect: 'Rectangle', circle: 'Circle', arc: 'Arc', polyline: 'Path', text: 'Text' };
const POINT_NAMES: Record<Graphic['kind'], (i: number) => string> = {
  line: (i) => (i ? 'End' : 'Start'),
  rect: (i) => (i ? 'Opposite corner' : 'Corner'),
  circle: () => 'Centre',
  arc: (i) => ['Start', 'On the way', 'End'][i]!,
  polyline: (i) => `Point ${i + 1}`,
  text: () => 'Middle',
};
const START: Record<Graphic['kind'], Graphic> = {
  line: { kind: 'line', points: [{ x: mm(-1), y: 0 }, { x: mm(1), y: 0 }] },
  rect: { kind: 'rect', points: [{ x: mm(-1), y: mm(-1) }, { x: mm(1), y: mm(1) }] },
  circle: { kind: 'circle', points: [{ x: 0, y: 0 }], radius: mm(1) },
  arc: { kind: 'arc', points: [{ x: mm(-1), y: 0 }, { x: 0, y: mm(-1) }, { x: mm(1), y: 0 }] },
  polyline: { kind: 'polyline', points: [{ x: mm(-1), y: 0 }, { x: 0, y: mm(-1) }, { x: mm(1), y: 0 }] },
  text: { kind: 'text', points: [{ x: 0, y: 0 }], text: 'Text', size: mm(1.27) },
};
const LAYERS = [
  { value: 'silkscreen', label: 'Silkscreen, printed on the board' },
  { value: 'fabrication', label: 'Fabrication, the part itself' },
  { value: 'courtyard', label: 'Courtyard, space to keep clear' },
] as const;

/** Exact numbers instead of drawing by finger: a footprint outline has to be right, not close. */
export function GraphicsEditor({ kind, graphics, unit, onChange }: { kind: 'symbol' | 'footprint'; graphics: readonly Graphic[]; unit?: number; onChange: (graphics: Graphic[]) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState<Graphic['kind']>('line');
  const g = open === null ? undefined : graphics[open];
  const set = (next: Partial<Graphic>) => onChange(graphics.map((x, i) => (i === open ? clean({ ...x, ...next }) : x)));
  const shown = graphics.map((x, i) => ({ x, i })).filter(({ x }) => unit === undefined || x.unit === undefined || x.unit === unit);
  return (
    <div className="space-y-3">
      {shown.length > 0 && (
        <ul className={`divide-y divide-line ${CARD}`}>
          {shown.map(({ x, i }) => (
            <li key={i}>
              <button type="button" onClick={() => setOpen(i)} className="flex min-h-12 w-full items-center justify-between gap-3 px-4 text-left hover:bg-raised">
                <span>{x.kind === 'text' ? `Text "${x.text}"` : NAMES[x.kind]}</span>
                <span className="text-sm text-muted">{x.layer ?? ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Select label="Shape" value={adding} onChange={setAdding} options={(Object.keys(NAMES) as Graphic['kind'][]).map((k) => ({ value: k, label: NAMES[k] }))} />
      <Button
        onClick={() => {
          onChange([...graphics, { ...structuredClone(START[adding]), ...(kind === 'footprint' ? { layer: 'silkscreen' as const } : unit ? { unit } : {}) }]);
          setOpen(graphics.length);
        }}
      >
        Add shape
      </Button>
      <Dialog title={g ? NAMES[g.kind] : ''} open={g !== undefined} onClose={() => setOpen(null)} drawer>
        {g && (
          <div className="space-y-4">
            {kind === 'footprint' && <Select label="Layer" value={g.layer ?? 'fabrication'} onChange={(layer) => set({ layer })} options={LAYERS} />}
            {g.kind === 'text' && <TextField label="Text" value={g.text ?? ''} validate={(v) => (v.trim() ? null : 'Enter some text.')} onCommit={(text) => set({ text })} />}
            {g.points.slice(0, 40).map((p, i) => (
              <fieldset key={i} className="grid grid-cols-2 gap-3">
                <legend className="mb-1 text-sm">{POINT_NAMES[g.kind](i)}</legend>
                <MmField label="X, right" value={p.x} onCommit={(x) => set({ points: g.points.map((q, j) => (j === i ? { ...q, x } : q)) })} />
                <MmField label="Y, down" value={p.y} onCommit={(y) => set({ points: g.points.map((q, j) => (j === i ? { ...q, y } : q)) })} />
              </fieldset>
            ))}
            {g.kind === 'polyline' && (
              <div className="flex gap-2">
                <Button onClick={() => set({ points: [...g.points, { ...g.points.at(-1)! }] })}>Add a point</Button>
                {g.points.length > 2 && <Button onClick={() => set({ points: g.points.slice(0, -1) })}>Remove the last</Button>}
              </div>
            )}
            {g.kind === 'circle' && <MmField label="Radius" value={g.radius} positive onCommit={(radius) => set({ radius })} />}
            {g.kind === 'text' ? <MmField label="Height" value={g.size} positive onCommit={(size) => set({ size })} /> : <MmField label="Line width" value={g.stroke} positive onCommit={(stroke) => set({ stroke })} onClear={() => set({ stroke: undefined })} />}
            {g.kind !== 'text' && g.kind !== 'line' && <Check label="Filled" checked={g.fill !== undefined} onChange={(on) => set({ fill: on ? (kind === 'symbol' ? 'body' : 'ink') : undefined })} />}
            <div className="flex justify-between">
              <Button
                look="quiet"
                onClick={() => {
                  setOpen(null);
                  onChange(graphics.filter((_, i) => i !== open));
                }}
              >
                Delete
              </Button>
              <Button look="primary" onClick={() => setOpen(null)}>
                Done
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
