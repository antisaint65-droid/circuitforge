import { useId, useState } from 'react';
import { type Pin, type PinType, pinTypeSchema } from '@/shared/components/model';
import { directionFromType } from '@/shared/components/packages';
import { check } from '@/shared/core/schema';
import { Button, Dialog, Select, TextField } from '@/shared/ui/controls';
import { editDefinition, type TabProps } from './Editor';
import { SourceFields } from './fields';
import { CARD, Check, plural, Problem, typeName } from './pieces';
import { clean, newPinId, parsePins } from './pins';

const TYPES: PinType[] = ['input', 'output', 'bidirectional', 'passive', 'power_in', 'power_out', 'open_collector', 'open_drain', 'open_emitter', 'tri_state', 'no_connect', 'free', 'unspecified'];

export function PinsTab({ draft, change }: TabProps) {
  const { definition: d } = draft;
  const [editing, setEditing] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const setPins = (pins: Pin[]) => editDefinition(change)({ pins });
  const pin = d.pins.find((p) => p.id === editing);
  const add = () => {
    const highest = d.pins.reduce((n, p) => Math.max(n, Number(p.number) || 0), 0);
    const number = String(highest + 1);
    const id = newPinId(number, d.pins);
    setPins([...d.pins, { id, number, name: '', type: 'unspecified', required: true }]);
    setEditing(id);
  };
  return (
    <div className="space-y-4">
      <p className="text-muted">Use the numbers printed in the datasheet. They tie the symbol to the footprint.</p>
      <div className="flex flex-wrap gap-2">
        <Button look="primary" onClick={add}>
          Add a pin
        </Button>
        <Button onClick={() => setPasting(true)}>Type a list</Button>
      </div>
      {d.pins.length > 0 && (
        <ul className={`divide-y divide-line ${CARD}`}>
          {d.pins.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => setEditing(p.id)} className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left hover:bg-raised">
                <span className="min-w-10 font-semibold text-gold tabular-nums">{p.number || '?'}</span>
                <span className="flex-1">{p.name || 'No name'}</span>
                <span className="text-sm text-muted">{[typeName(p.type), p.role, p.unit && `section ${p.unit}`].filter(Boolean).join(', ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={`p-4 ${CARD}`}>
        <h3 className="mb-3 font-semibold">Where the pinout came from</h3>
        <SourceFields value={d.provenance?.pins} onChange={(pins) => editDefinition(change)({ provenance: { ...d.provenance, pins } })} />
      </div>
      <Dialog title={pin ? `Pin ${pin.number}` : ''} open={pin !== undefined} onClose={() => setEditing(null)} drawer>
        {pin && (
          <PinForm
            key={pin.id}
            pin={pin}
            others={d.pins.filter((p) => p.id !== pin.id)}
            onChange={(next) => change((x) => ({ ...x, definition: { ...withoutPinCheck(x.definition), pins: x.definition.pins.map((p) => (p.id === pin.id ? next : p)) } }))}
            onRemove={() => {
              setEditing(null);
              setPins(d.pins.filter((p) => p.id !== pin.id));
            }}
            onDone={() => setEditing(null)}
          />
        )}
      </Dialog>
      <Dialog title="Type a list of pins" open={pasting} onClose={() => setPasting(false)}>
        <PasteForm
          existing={d.pins}
          onAdd={(pins) => {
            setPins([...d.pins, ...pins]);
            setPasting(false);
          }}
        />
      </Dialog>
    </div>
  );
}

/** A pinout that was verified and then edited is no longer the one that was verified. */
function withoutPinCheck<T extends TabProps['draft']['definition']>(d: T): T {
  if (!d.provenance?.pins?.check) return d;
  const { check: _check, ...pins } = d.provenance.pins;
  return { ...d, provenance: { ...d.provenance, pins } };
}

function PinForm({ pin, others, onChange, onRemove, onDone }: { pin: Pin; others: readonly Pin[]; onChange: (pin: Pin) => void; onRemove: () => void; onDone: () => void }) {
  const set = (next: Partial<Pin>) => onChange(clean({ ...pin, ...next }));
  const range = (text: string): Pin['voltageRange'] | null => {
    if (!text.trim()) return undefined;
    const [, a, b] = /^\s*(-?[\d.]+)\s*(?:V\s*)?(?:to|\.\.|–|-)\s*(-?[\d.]+)\s*V?\s*$/i.exec(text) ?? [];
    const [min, max] = [Number(a), Number(b)];
    return a !== undefined && Number.isFinite(min) && Number.isFinite(max) && min <= max ? { min, max } : null;
  };
  const implied = directionFromType(pin.type);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Number" value={pin.number} validate={(v) => (!v.trim() ? 'Enter a number.' : others.some((o) => o.number === v.trim()) ? 'Another pin has this number.' : null)} onCommit={(number) => set({ number: number.trim() })} />
        <TextField label="Name" value={pin.name} onCommit={(name) => set({ name: name.trim() })} />
      </div>
      <Select
        label="Electrical type"
        value={pin.type}
        onChange={(type) => {
          if (check(pinTypeSchema, type).ok) set({ type, required: type !== 'no_connect', direction: undefined, ...(type === 'no_connect' && { role: undefined }) });
        }}
        options={TYPES.map((t) => ({ value: t, label: typeName(t) }))}
      />
      {implied === null && pin.type !== 'no_connect' && (
        <Select label="Direction" value={pin.direction ?? ''} onChange={(v) => set({ direction: (v || undefined) as Pin['direction'] })} options={[{ value: '', label: 'Not stated' }, { value: 'in', label: 'In' }, { value: 'out', label: 'Out' }, { value: 'both', label: 'Both' }]} />
      )}
      <Select label="Power" value={pin.role ?? ''} onChange={(v) => set({ role: (v || undefined) as Pin['role'] })} options={[{ value: '', label: 'Not a supply pin' }, { value: 'power', label: 'Power' }, { value: 'ground', label: 'Ground' }]} />
      <Select label="Active" value={pin.active ?? ''} onChange={(v) => set({ active: (v || undefined) as Pin['active'] })} options={[{ value: '', label: 'Not stated' }, { value: 'high', label: 'High' }, { value: 'low', label: 'Low' }]} />
      <TextField label="What it does (optional)" value={pin.function ?? ''} onCommit={(v) => set({ function: v.trim() || undefined })} />
      <TextField label="Other functions, separated by commas" value={(pin.alternates ?? []).join(', ')} onCommit={(v) => set({ alternates: v.split(',').map((s) => s.trim()).filter(Boolean) })} />
      <TextField label="Voltage it tolerates, such as 1.8 to 3.6" value={pin.voltageRange ? `${pin.voltageRange.min} to ${pin.voltageRange.max}` : ''} suffix="V" validate={(v) => (range(v) === null ? 'Write it as 1.8 to 3.6.' : null)} onCommit={(v) => set({ voltageRange: range(v) ?? undefined })} />
      <TextField label="Section, for parts with several" value={pin.unit ? String(pin.unit) : ''} hint="Empty means the pin serves every section." validate={(v) => (v.trim() && !(Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) <= 100) ? 'Enter 1 to 100, or nothing.' : null)} onCommit={(v) => set({ unit: Number(v) || undefined })} />
      <Check label="Leaving it unconnected is a mistake" checked={pin.required} onChange={(required) => set({ required })} />
      <Check label="Inversion circle" checked={pin.inverted ?? false} onChange={(v) => set({ inverted: v || undefined })} />
      <Check label="Clock mark" checked={pin.clock ?? false} onChange={(v) => set({ clock: v || undefined })} />
      <Check label="Hidden on the symbol" checked={pin.hidden ?? false} onChange={(v) => set({ hidden: v || undefined })} />
      <div className="flex justify-between gap-2">
        <Button look="quiet" onClick={onRemove}>
          Delete pin
        </Button>
        <Button look="primary" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

function PasteForm({ existing, onAdd }: { existing: readonly Pin[]; onAdd: (pins: Pin[]) => void }) {
  const [text, setText] = useState('');
  const id = useId();
  const { pins, problems } = parsePins(text, existing);
  return (
    <div className="space-y-4">
      <p id={`${id}-help`} className="text-muted">
        One pin on each line: number, name, type. For example: 1, VCC, power
      </p>
      <label htmlFor={id} className="sr-only">
        Pins
      </label>
      <textarea id={id} aria-describedby={`${id}-help`} rows={8} value={text} onChange={(e) => setText(e.target.value)} className="w-full rounded-md border border-line bg-ground p-3 text-base text-ink" />
      <Problem>{problems.slice(0, 5).join(' ')}</Problem>
      <div className="flex justify-end">
        <Button look="primary" disabled={!pins.length || problems.length > 0} onClick={() => onAdd(pins)}>
          Add {plural(pins.length, 'pin')}
        </Button>
      </div>
    </div>
  );
}
