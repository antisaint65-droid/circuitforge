import { useState } from 'react';
import { mm } from '@/shared/core/units';
import type { ShapeSummary } from '@/shared/library/model';
import type { SymbolShape } from '@/shared/shapes/model';
import { Button, Dialog, Section, Select } from '@/shared/ui/controls';
import { SymbolDrawing } from '@/shared/ui/drawings';
import { type TabProps, withBox } from './Editor';
import { MmField } from './fields';
import { GraphicsEditor } from './GraphicsEditor';
import { CARD, Origin } from './pieces';

const GRID = mm(2.54);

export function SymbolTab({ draft, change, library }: TabProps) {
  const { definition: d, symbols } = draft;
  const [index, setIndex] = useState(0);
  const [unit, setUnit] = useState(1);
  const [choosing, setChoosing] = useState(false);
  const [moving, setMoving] = useState<string | null>(null);
  const symbol = symbols[index] ?? symbols[0];
  if (!d.pins.length) return <p className="text-muted">Add the pins first. A symbol is then drawn from them, and you can change it here.</p>;
  if (!symbol) return <Button onClick={() => change(withBox)}>Draw a box with the pins</Button>;

  const units = Math.max(1, ...d.pins.map((p) => p.unit ?? 1));
  const shown = Math.min(unit, units);
  const set = (next: Partial<SymbolShape>) => change((x) => ({ ...x, symbols: x.symbols.map((s) => (s.id === symbol.id ? { ...s, ...next } : s)) }));
  const placed = symbol.pins.find((p) => p.pinId === moving && p.unit === shown);
  const placePin = (next: Partial<SymbolShape['pins'][number]>) => set({ pins: symbol.pins.map((p) => (p === placed ? { ...p, ...next } : p)) });
  const missing = d.pins.filter((p) => !p.hidden && !symbol.pins.some((s) => s.pinId === p.id));
  return (
    <div className="space-y-4">
      {symbols.length > 1 && <Select label="Drawing" value={String(symbols.indexOf(symbol))} onChange={(v) => setIndex(Number(v))} options={symbols.map((s, i) => ({ value: String(i), label: `${i + 1}. ${d.symbols?.find((x) => x.ref === s.id)?.name ?? s.name}` }))} />}
      {units > 1 && <Select label="Section" value={String(shown)} onChange={(v) => setUnit(Number(v))} options={Array.from({ length: units }, (_, i) => ({ value: String(i + 1), label: symbol.unitNames?.[i] ?? `Section ${i + 1}` }))} />}
      <SymbolDrawing symbol={symbol} pins={d.pins} unit={shown} className={`max-h-96 p-2 ${CARD}`} />
      {missing.length > 0 && <p className="text-warn">Not on the drawing: pin {missing.map((p) => p.number).join(', ')}. Draw it again from the pins, or the part cannot be published.</p>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => change((x) => (index === 0 ? withBox(x) : { ...x, symbols: x.symbols.map((s) => (s.id === symbol.id ? { ...s, ...redraw(x) } : s)) }))}>Draw again from the pins</Button>
        <Button onClick={() => setChoosing(true)}>Use one from the library</Button>
        <Button
          onClick={() => {
            const id = `sym-${draft.id}-${symbols.length + 1}@1`;
            if (symbols.some((s) => s.id === id)) return;
            change((x) => ({ ...x, symbols: [...x.symbols, { ...symbol, id, version: 1, source: 'user', name: `${d.name || 'Symbol'} ${symbols.length + 1}` }], definition: { ...x.definition, symbols: [...(x.definition.symbols ?? []), { ref: id, name: `Drawing ${symbols.length + 1}` }] } }));
            setIndex(symbols.length);
          }}
        >
          Add another drawing
        </Button>
        {symbols.length > 1 && (
          <Button
            look="quiet"
            onClick={() => {
              change((x) => ({ ...x, symbols: x.symbols.filter((s) => s.id !== symbol.id), definition: { ...x.definition, symbols: x.definition.symbols?.filter((s) => s.ref !== symbol.id) } }));
              setIndex(0);
            }}
          >
            Delete this drawing
          </Button>
        )}
      </div>
      <Section title="Pins on the drawing">
        <ul className={`divide-y divide-line ${CARD}`}>
          {symbol.pins
            .filter((p) => p.unit === shown)
            .map((p, i) => {
              const pin = d.pins.find((x) => x.id === p.pinId);
              return (
                <li key={`${p.pinId}-${i}`}>
                  <button type="button" onClick={() => setMoving(p.pinId)} className="flex min-h-12 w-full items-center justify-between gap-3 px-4 text-left hover:bg-raised">
                    <span>
                      <span className="font-semibold text-gold">{pin?.number ?? '?'}</span> {pin?.name ?? 'This pin was deleted'}
                    </span>
                    <span className="text-sm text-muted">{p.side}</span>
                  </button>
                </li>
              );
            })}
        </ul>
      </Section>
      <Section title="Lines and shapes">
        <GraphicsEditor kind="symbol" unit={units > 1 ? shown : undefined} graphics={symbol.graphics ?? []} onChange={(graphics) => set({ graphics })} />
      </Section>
      <Dialog title={`Place pin ${d.pins.find((p) => p.id === moving)?.number ?? ''}`} open={placed !== undefined} onClose={() => setMoving(null)} drawer>
        {placed && (
          <div className="space-y-4">
            <Select label="Side of the body" value={placed.side} onChange={(side) => placePin({ side })} options={(['left', 'right', 'top', 'bottom'] as const).map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }))} />
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={() => placePin({ position: { ...placed.position, x: placed.position.x - GRID } })}>Move left</Button>
              <Button onClick={() => placePin({ position: { ...placed.position, x: placed.position.x + GRID } })}>Move right</Button>
              <Button onClick={() => placePin({ position: { ...placed.position, y: placed.position.y - GRID } })}>Move up</Button>
              <Button onClick={() => placePin({ position: { ...placed.position, y: placed.position.y + GRID } })}>Move down</Button>
            </div>
            <MmField label="Length" value={placed.length ?? 0} onCommit={(length) => placePin({ length: Math.max(0, length) })} />
            <p className="text-sm text-muted">Each step is 2.54 mm, the usual schematic grid. Wires join only on it.</p>
          </div>
        )}
      </Dialog>
      <ShapePicker
        kind="symbol"
        library={library}
        open={choosing}
        onClose={() => setChoosing(false)}
        onPick={(shape) => {
          change((x) => ({ ...x, symbols: [structuredClone(shape) as SymbolShape, ...x.symbols.filter((s) => s.id !== symbol.id && s.id !== shape.id)], definition: { ...x.definition, symbols: [{ ref: shape.id, name: shape.name }, ...(x.definition.symbols ?? []).filter((s) => s.ref !== symbol.id && s.ref !== shape.id)] } }));
          setIndex(0);
        }}
      />
    </div>
  );
}

function redraw(draft: TabProps['draft']): Partial<SymbolShape> {
  const { pins, graphics, width, height } = withBox({ ...draft, symbols: [] }).symbols[0]!;
  return { pins, graphics, width, height };
}

export function ShapePicker({ kind, library, open, onClose, onPick }: { kind: ShapeSummary['kind']; library: TabProps['library']; open: boolean; onClose: () => void; onPick: (shape: NonNullable<Awaited<ReturnType<TabProps['library']['shape']>>>) => void }) {
  const { shapes } = library.store();
  const [query, setQuery] = useState('');
  const found = shapes.filter((s) => s.kind === kind && s.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Dialog title={`Choose a ${kind}`} open={open} onClose={onClose} drawer>
      <div className="space-y-3">
        <input type="search" aria-label="Find by name" placeholder="Find by name" value={query} onChange={(e) => setQuery(e.target.value)} className="min-h-12 w-full rounded-md border border-line bg-ground px-3 text-base text-ink" />
        <ul className="divide-y divide-line">
          {found.slice(0, 50).map((s) => (
            <li key={s.base}>
              <button
                type="button"
                className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left hover:bg-raised"
                onClick={async () => {
                  const shape = await library.shape(s.kind, s.base);
                  if (shape) onPick(shape);
                  onClose();
                }}
              >
                <span>{s.name}</span>
                <span className="flex shrink-0 items-center gap-2 text-sm text-muted">
                  {s.count} {kind === 'footprint' ? 'pads' : 'pins'}
                  <Origin source={s.source} />
                </span>
              </button>
            </li>
          ))}
        </ul>
        {found.length > 50 && <p className="text-muted">And {found.length - 50} more. Type more of the name.</p>}
        {found.length === 0 && <p className="text-muted">Nothing matches.</p>}
      </div>
    </Dialog>
  );
}
