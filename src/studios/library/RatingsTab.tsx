import { useState } from 'react';
import { type Characteristic, characteristicName, describeRange, findProperty, LIMIT_WORDS, LIMITS, PROPERTIES } from '@/shared/components/characteristics';
import { trustOf } from '@/shared/components/provenance';
import { Button, Dialog, Select, TextField } from '@/shared/ui/controls';
import { editDefinition, type TabProps } from './Editor';
import { QuantityField, SourceFields } from './fields';
import { CARD, TrustMark } from './pieces';
import { clean } from './pins';

const UNITS = ['V', 'A', 'W', 'Ω', 'F', 'H', 'Hz', 's', '°C', '°C/W', '%', 'C', 'B', 'dB', 'm', ''];

export function RatingsTab({ draft: { definition: d }, change }: TabProps) {
  const list = d.characteristics ?? [];
  const [open, setOpen] = useState<number | null>(null);
  const setList = (characteristics: Characteristic[]) => editDefinition(change)({ characteristics });
  const c = open === null ? undefined : list[open];
  /** A figure that changes is no longer the figure someone checked. */
  const set = (next: Partial<Characteristic>) =>
    setList(
      list.map((x, i) => {
        if (i !== open) return x;
        const { check: _check, ...provenance } = x.provenance;
        return clean({ ...x, provenance, ...next });
      }),
    );
  return (
    <div className="space-y-4">
      <p className="text-muted">Enter only what the datasheet says. If it gives no figure, set the source to "Not available" instead of guessing.</p>
      <Button
        look="primary"
        onClick={() => {
          setList([...list, { property: 'supply_voltage', limit: 'recommended', unit: 'V', provenance: { basis: 'user', enteredAt: Date.now() } }]);
          setOpen(list.length);
        }}
      >
        Add a rating
      </Button>
      {list.length > 0 && (
        <ul className={`divide-y divide-line ${CARD}`}>
          {list.map((x, i) => (
            <li key={i}>
              <button type="button" onClick={() => setOpen(i)} className="block min-h-14 w-full px-4 py-2 text-left hover:bg-raised">
                <span className="flex flex-wrap justify-between gap-x-4">
                  <span>{characteristicName(x)}</span>
                  <span className="font-semibold">{describeRange(x)}</span>
                </span>
                <span className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
                  {LIMIT_WORDS[x.limit].label}
                  <TrustMark trust={trustOf(x.provenance)} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Dialog title={c ? characteristicName(c) : ''} open={c !== undefined} onClose={() => setOpen(null)} drawer>
        {c && (
          <div className="space-y-4">
            <Select
              label="Property"
              value={c.property}
              onChange={(property) => {
                const unit = findProperty(property)?.unit ?? c.unit;
                // Volts entered for one property must not turn into amps for another.
                set({ property, unit, name: property === 'custom' ? (c.name ?? '') : undefined, ...(unit !== c.unit && { min: undefined, typ: undefined, max: undefined }) });
              }}
              options={[...PROPERTIES.map((p) => ({ value: p.id, label: p.label })), { value: 'custom', label: 'Something else' }]}
            />
            {c.property === 'custom' && (
              <>
                <TextField label="Name" value={c.name ?? ''} onCommit={(name) => set({ name: name.trim() })} />
                <Select label="Unit" value={c.unit} onChange={(unit) => set({ unit, min: undefined, typ: undefined, max: undefined })} options={UNITS.map((u) => ({ value: u, label: u || 'None' }))} />
              </>
            )}
            <Select label="Kind of figure" value={c.limit} onChange={(limit) => set({ limit })} options={LIMITS.map((l) => ({ value: l, label: LIMIT_WORDS[l].label }))} />
            <p className="text-sm text-muted">{LIMIT_WORDS[c.limit].meaning}</p>
            {c.provenance.basis !== 'unknown' && (
              <div className="grid gap-3 min-[28rem]:grid-cols-3">
                <QuantityField label="Minimum" unit={c.unit} value={c.min} onCommit={(min) => set({ min })} />
                <QuantityField label="Typical" unit={c.unit} value={c.typ} onCommit={(typ) => set({ typ })} />
                <QuantityField label="Maximum" unit={c.unit} value={c.max} onCommit={(max) => set({ max })} />
              </div>
            )}
            <TextField label="Conditions (optional)" value={c.conditions ?? ''} hint="Such as: at 25 °C, 20 mA" onCommit={(v) => set({ conditions: v.trim() || undefined })} />
            {(d.packages?.length ?? 0) > 0 && <Select label="Holds for" value={c.packageId ?? ''} onChange={(v) => set({ packageId: v || undefined })} options={[{ value: '', label: 'Every package' }, ...d.packages!.map((p) => ({ value: p.id, label: p.name }))]} />}
            <SourceFields
              value={c.provenance}
              allowUnknown
              onChange={(provenance) => setList(list.map((x, i) => (i === open ? clean({ ...x, provenance, ...(provenance.basis === 'unknown' && { min: undefined, typ: undefined, max: undefined }) }) : x)))}
            />
            <div className="flex justify-between">
              <Button
                look="quiet"
                onClick={() => {
                  setOpen(null);
                  setList(list.filter((_, i) => i !== open));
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
