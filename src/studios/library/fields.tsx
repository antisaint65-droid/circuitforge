import { useState } from 'react';
import { type Provenance, trustOf } from '@/shared/components/provenance';
import { parseQuantity } from '@/shared/core/quantity';
import { fromNm, toNm } from '@/shared/core/units';
import { Button, PlainInput, Select, TextField } from '@/shared/ui/controls';
import { Check, TrustMark } from './pieces';

/** Millimetres on screen, whole nanometres underneath. */
export function MmField(props: { label: string; value: number | undefined; onCommit: (nm: number) => void; /** Lets the box be emptied, for sizes that may be unstated. */ onClear?: () => void; positive?: boolean; hint?: string }) {
  const shown = props.value === undefined ? '' : String(Number(fromNm(props.value, 'mm').toFixed(6)));
  return (
    <TextField
      label={props.label}
      value={shown}
      suffix="mm"
      inputMode="text"
      hint={props.hint}
      validate={(text) => {
        if (props.onClear && !text.trim()) return null;
        const mm = readMm(text);
        return mm === null ? 'Enter a number in mm.' : props.positive && mm <= 0 ? 'Enter a size above zero.' : Math.abs(mm) > 1000 ? 'Enter at most 1000 mm.' : null;
      }}
      onCommit={(text) => (text.trim() ? props.onCommit(toNm(readMm(text)!, 'mm')) : props.onClear?.())}
    />
  );
}
export const readMm = (text: string): number | null => {
  const number = Number(text.trim().replace(/\s*mm$/i, '').replace(',', '.'));
  return text.trim() && Number.isFinite(number) ? number : null;
};

/** An empty box means "not stated", and stays that way. */
export function QuantityField(props: { label: string; unit: string; value: number | undefined; onCommit: (value: number | undefined) => void }) {
  return (
    <TextField
      label={props.label}
      value={props.value === undefined ? '' : String(props.value)}
      suffix={props.unit}
      validate={(text) => (text.trim() && parseQuantity(text, props.unit) === null ? `Enter a figure in ${props.unit || 'plain numbers'}, such as ${props.unit === 'V' ? '3.3 or 500m' : '10 or 4k7'}.` : null)}
      onCommit={(text) => props.onCommit(text.trim() ? parseQuantity(text, props.unit)! : undefined)}
    />
  );
}

const BASES: { value: Provenance['basis']; label: string }[] = [
  { value: 'manufacturer', label: 'Manufacturer document' },
  { value: 'third_party', label: 'Someone else' },
  { value: 'user', label: 'Entered by me' },
  { value: 'estimated', label: 'Estimate' },
];

/**
 * Where a figure came from. Changing anything here clears an earlier check,
 * because the check was about what it said before.
 */
export function SourceFields({ value, onChange, allowUnknown }: { value: Provenance | undefined; onChange: (source: Provenance) => void; allowUnknown?: boolean }) {
  const source: Provenance = value ?? { basis: 'unknown' };
  const [name, setName] = useState('');
  const [compared, setCompared] = useState(false);
  const change = (next: Partial<Provenance>) => {
    const { check: _check, ...rest } = { ...source, ...next };
    onChange({ ...rest, enteredAt: Date.now() });
  };
  const optional = (key: 'document' | 'location' | 'url' | 'note' | 'enteredBy') => (text: string) => {
    const { [key]: _old, ...rest } = source;
    const { check: _check, ...clean } = rest;
    onChange({ ...clean, ...(text.trim() && { [key]: text.trim() }), enteredAt: Date.now() });
  };
  const ready = source.document?.trim() && source.location?.trim();
  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">Where this came from</legend>
      <Select label="Source" value={source.basis} onChange={(basis) => change({ basis })} options={[...BASES, ...(allowUnknown || source.basis === 'unknown' ? [{ value: 'unknown' as const, label: allowUnknown ? 'Not available' : 'Not said yet' }] : [])]} />
      {source.basis !== 'unknown' && source.basis !== 'user' && (
        <>
          <TextField label="Document, with its number" value={source.document ?? ''} onCommit={optional('document')} />
          <TextField label="Page, section or table" value={source.location ?? ''} onCommit={optional('location')} />
          <TextField label="Web address (optional)" value={source.url ?? ''} onCommit={optional('url')} />
        </>
      )}
      <TextField label="Note (optional)" value={source.note ?? ''} onCommit={optional('note')} />
      <TrustMark trust={trustOf(source)} />
      {source.basis === 'manufacturer' && trustOf(source) !== 'verified' && (
        <div className="space-y-3 rounded-md border border-line p-3">
          <p className="text-sm text-muted">{ready ? 'If you have the document open and this matches it, you can mark it as verified.' : 'Name the document and page to be able to mark this as verified.'}</p>
          {ready && (
            <>
              <Check label="I compared this with that page" checked={compared} onChange={setCompared} />
              <PlainInput label="Your name" value={name} onChange={setName} />
              <Button
                disabled={!compared || !name.trim()}
                onClick={() => {
                  onChange({ ...source, check: { by: name.trim(), at: Date.now(), method: 'person', where: 'here' } });
                  setCompared(false);
                }}
              >
                Mark as verified
              </Button>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
}
