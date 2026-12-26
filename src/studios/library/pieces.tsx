import type { ReactNode } from 'react';
import type { ComponentDefinition, Pin } from '@/shared/components/model';
import { type Provenance, TRUST_WORDS, type Trust, trustOf } from '@/shared/components/provenance';
import type { ConversionNote } from '@/shared/kicad/tree';
import type { Category } from '@/shared/library/categories';
import type { ComponentSummary } from '@/shared/library/model';
import { LIBRARY_COVERAGE_NOTE } from '@/shared/library/rules';
import { type Route, routeHref } from '@/shared/navigation/routes';
import { useServices } from '@/shared/services/context';
import { Icon } from '@/shared/ui/Icon';
import type { ValidationReport } from '@/shared/validation/model';

export const LINK = 'inline-flex min-h-11 items-center text-gold underline underline-offset-4';
export const CARD = 'rounded-lg border border-line bg-panel';
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Addresses inside this studio, keeping the open project open. */
export function useLinks() {
  const projectId = useServices().projects((s) => s.current?.id ?? null);
  const inProject = useProjectInAddress();
  const to = (item?: string): Route => ({ page: 'studio', studio: 'library', projectId: inProject ? projectId : null, ...(item && { item }) });
  return { to, href: (item?: string) => routeHref(to(item)) };
}
/** Someone who opened the library outside a project stays outside it. */
const useProjectInAddress = () => window.location.hash.startsWith('#p-');

const ORIGIN = { builtin: 'Built in', user: 'Yours', kicad: 'Imported from KiCad', imported: 'Imported' } as const;
export const originName = (source: ComponentDefinition['source']) => ORIGIN[source];
export function Origin({ source }: { source: ComponentDefinition['source'] }) {
  return <span className={`inline-block rounded border px-1.5 text-sm ${source === 'user' ? 'border-gold text-gold' : 'border-line text-muted'}`}>{ORIGIN[source]}</span>;
}

const TRUST_LOOK: Record<Trust, { icon: 'check' | 'info' | 'warning'; color: string }> = {
  verified: { icon: 'check', color: 'text-trace-ink' },
  software_read: { icon: 'info', color: 'text-note' },
  claimed_verified: { icon: 'warning', color: 'text-warn' },
  manufacturer_unchecked: { icon: 'warning', color: 'text-warn' },
  third_party: { icon: 'info', color: 'text-note' },
  user: { icon: 'info', color: 'text-note' },
  estimated: { icon: 'warning', color: 'text-warn' },
  unknown: { icon: 'warning', color: 'text-warn' },
};
export function TrustMark({ trust }: { trust: Trust }) {
  const { icon, color } = TRUST_LOOK[trust];
  return (
    <span className="inline-flex items-center gap-1 text-sm text-muted">
      <Icon name={icon} className={`size-4 ${color}`} />
      {TRUST_WORDS[trust].short}
    </span>
  );
}

/** A part is only as certain as its least certain fact. */
export function trustSentence({ total, verified, weakest }: { total: number; verified: number; weakest: string }): string {
  const { short } = TRUST_WORDS[weakest as Trust] ?? TRUST_WORDS.unknown;
  if (total > 0 && verified === total) return 'Every figure and the pinout were compared with the manufacturer document by a person.';
  return `${verified} of ${total} facts are manufacturer-verified. The least certain: ${short.toLowerCase()}.`;
}

export const SAFE_LINK = { target: '_blank', rel: 'noopener noreferrer nofollow', referrerPolicy: 'no-referrer' } as const;

/** Everything known about where something came from. */
export function Source({ source }: { source: Provenance | undefined }) {
  const trust = trustOf(source);
  const parts = [source?.document, source?.location].filter(Boolean).join(', ');
  return (
    <details className="text-sm text-muted">
      <summary className="flex min-h-11 items-center">
        <TrustMark trust={trust} />
      </summary>
      <div className="space-y-1 pb-3">
        <p>{TRUST_WORDS[trust].long}</p>
        {parts && <p>Source: {parts}</p>}
        {source?.manufacturer && <p>Maker: {source.manufacturer}</p>}
        {source?.enteredBy && <p>Entered by {source.enteredBy}{source.enteredAt ? ` on ${new Date(source.enteredAt).toLocaleDateString()}` : ''}</p>}
        {source?.check && <p>{source.check.method === 'person' ? 'Checked' : 'Read'} by {source.check.by} on {new Date(source.check.at).toLocaleDateString()}{source.check.where === 'elsewhere' ? ', according to the imported file' : ''}</p>}
        {source?.note && <p>{source.note}</p>}
        {source?.url && /^https?:\/\//i.test(source.url) && (
          <a href={source.url} {...SAFE_LINK} className={LINK}>
            Open the document
          </a>
        )}
      </div>
    </details>
  );
}

const SEVERITY = { error: { color: 'text-danger', word: 'Error' }, warning: { color: 'text-warn', word: 'Warning' }, info: { color: 'text-note', word: 'Note' } } as const;

/** Findings always show, in every learning mode. */
export function Report({ report }: { report: ValidationReport }) {
  const { counts, findings, failedRules } = report;
  return (
    <div data-testid="part-checks">
      <p role="status">{findings.length ? [plural(counts.error, 'error'), plural(counts.warning, 'warning'), plural(counts.info, 'note')].join(', ') : 'The checks found nothing to correct.'}</p>
      {failedRules.length > 0 && <p className="mt-2 text-warn">These checks could not run: {failedRules.join(', ')}.</p>}
      <ul className="divide-y divide-line">
        {findings.slice(0, 60).map((f, i) => (
          <li key={i} className="flex gap-3 py-3">
            <Icon name={f.severity} className={`mt-0.5 size-5 ${SEVERITY[f.severity].color}`} />
            <div>
              <p>
                <span className="sr-only">{SEVERITY[f.severity].word}: </span>
                {f.message}
              </p>
              {f.remedy && <p className="text-sm">{f.remedy}</p>}
              <p className="text-sm text-muted">{f.explanation}</p>
            </div>
          </li>
        ))}
        {findings.length > 60 && <li className="py-3 text-muted">And {findings.length - 60} more.</li>}
      </ul>
      <p className="mt-2 text-sm text-muted">{LIBRARY_COVERAGE_NOTE}</p>
    </div>
  );
}

const LEVEL = { refused: 'Not imported', changed: 'Changed', left_out: 'Left out' } as const;
export function Notes({ notes }: { notes: readonly ConversionNote[] }) {
  // One message about many items reads as one line.
  const groups = Map.groupBy(notes, (n) => `${n.level}|${n.message}`);
  return (
    <ul className="divide-y divide-line">
      {[...groups.values()].slice(0, 80).map((group) => {
        const { level, message } = group[0]!;
        return (
          <li key={`${level}|${message}`} className="py-3">
            <p>
              <span className={level === 'refused' ? 'text-danger' : 'text-warn'}>{LEVEL[level]}:</span> {message}
            </p>
            <p className="text-sm text-muted">
              {group.slice(0, 5).map((n) => n.item).join(', ')}
              {group.length > 5 && ` and ${group.length - 5} more`}
            </p>
          </li>
        );
      })}
      {groups.size > 80 && <li className="py-3 text-muted">And {groups.size - 80} more kinds of note.</li>}
    </ul>
  );
}

export function PartRow({ part, href, category, end }: { part: ComponentSummary; href: string; category: string; end?: ReactNode }) {
  return (
    <div className="flex items-center">
      <a href={href} className="flex min-h-16 min-w-0 flex-1 flex-col justify-center px-4 py-2 hover:bg-raised">
        <span className="font-semibold">{part.name || 'Unnamed part'}</span>
        <span className="text-sm text-muted">{[part.manufacturer, part.partNumber !== part.name && part.partNumber, part.description].filter(Boolean).join(' · ')}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <Origin source={part.source} />
          {part.trust.total > 0 && part.trust.verified === part.trust.total && <TrustMark trust="verified" />}
          {category && <span>{category}</span>}
          <span>{plural(part.pinCount, 'pin')}</span>
        </span>
      </a>
      {end}
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="text-danger">
      {children}
    </p>
  ) : null;
}

/** The way back to the list, above every page but the list itself. */
export function BackToList({ title, children }: { title: string; children?: ReactNode }) {
  const { href } = useLinks();
  return (
    <div>
      <a href={href()} className="-ml-2 inline-flex min-h-11 items-center gap-1 px-2 text-gold">
        <Icon name="back" className="size-5" />
        All parts
      </a>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="text-2xl font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export const typeName = (type: Pin['type']) => type.replaceAll('_', ' ');

/** Categories inside others are listed under them. */
export function categoryOptions(categories: readonly Category[]): { value: string; label: string }[] {
  const under = (parent: string | undefined, depth: number): { value: string; label: string }[] =>
    depth > 8 ? [] : categories.filter((c) => c.parentId === parent).flatMap((c) => [{ value: c.id, label: `${'\u2003'.repeat(depth)}${c.name}` }, ...under(c.id, depth + 1)]);
  const listed = under(undefined, 0);
  // A category whose parent is missing still has to be reachable.
  return [...listed, ...categories.filter((c) => !listed.some((l) => l.value === c.id)).map((c) => ({ value: c.id, label: c.name }))];
}

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-4">
      {label}
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-6 accent-gold" />
    </label>
  );
}
