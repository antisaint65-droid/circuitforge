import { type ReactNode, useId } from 'react';
import { formatLength, fromNm, type LengthUnit, toNm } from '@/shared/core/units';
import type { Provenance } from '@/shared/components/provenance';
import { TRUST_WORDS, trustOf } from '@/shared/components/provenance';
import { TextField } from '@/shared/ui/controls';

export const readNumber = (text: string): number | null => {
  const n = Number(text.trim().replace(/\s*(mm|mil|°)$/i, '').replace(',', '.'));
  return text.trim() && Number.isFinite(n) ? n : null;
};

/** In the person's unit on screen, whole nanometres underneath. */
export function LengthField(props: { label: string; value: number; unit: LengthUnit; min?: number; onCommit: (nm: number) => void; hint?: string }) {
  const { unit, min } = props;
  return (
    <TextField
      label={props.label}
      value={String(Number(fromNm(props.value, unit).toFixed(unit === 'mm' ? 4 : 2)))}
      suffix={unit}
      hint={props.hint}
      validate={(text) => {
        const n = readNumber(text);
        if (n === null) return `Enter a number in ${unit}.`;
        if (min !== undefined && toNm(n, unit) < min) return `Enter at least ${formatLength(min, unit)}.`;
        return Math.abs(toNm(n, 'mm')) > 1e15 ? 'That is too far away.' : null;
      }}
      onCommit={(text) => props.onCommit(toNm(readNumber(text)!, unit))}
    />
  );
}

export function Slider(props: { label: string; value: number; onChange: (value: number) => void; hideLabel?: boolean; ends?: [string, string]; step?: number }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={props.hideLabel ? 'sr-only' : 'block text-sm text-muted'}>
        {props.label}
      </label>
      <input
        id={id}
        type="range"
        min={0}
        max={1}
        step={props.step ?? 0.01}
        value={props.value}
        aria-valuetext={`${Math.round(props.value * 100)}%`}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="h-11 w-full min-w-0 accent-gold"
      />
      {props.ends && (
        <div aria-hidden="true" className="-mt-2 flex justify-between text-sm text-muted">
          <span>{props.ends[0]}</span>
          <span>{props.ends[1]}</span>
        </div>
      )}
    </div>
  );
}

export function Toggle(props: { label: string; checked: boolean; onChange: (checked: boolean) => void; hideLabel?: boolean }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} className="size-6 shrink-0 accent-gold" />
      <span className={props.hideLabel ? 'sr-only' : ''}>{props.label}</span>
    </label>
  );
}

export function Problem({ children }: { children: string | null | undefined }) {
  return children ? (
    <p role="alert" className="text-danger">
      {children}
    </p>
  ) : null;
}

/** A web address from a library file is untrusted, so only ordinary web links are followed. */
const safeUrl = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : null);

export function Source({ of }: { of: Provenance | undefined }) {
  const trust = TRUST_WORDS[trustOf(of)];
  const url = safeUrl(of?.url);
  const where = [of?.document, of?.location].filter(Boolean).join(', ');
  return (
    <span className="block text-sm text-muted">
      {trust.short}
      {where && ': '}
      {where && (url ? <a href={url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-4">{where}</a> : where)}
      {of?.note && `. ${of.note}`}
    </span>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="py-2">
      <dt className="text-sm text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
