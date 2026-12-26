import { useDeferredValue, useId, useMemo, useState } from 'react';
import { findProperty, LIMIT_WORDS, LIMITS, PROPERTIES } from '@/shared/components/characteristics';
import { parseQuantity } from '@/shared/core/quantity';
import type { ComponentLibrary } from '@/shared/library/library';
import type { ComponentSummary } from '@/shared/library/model';
import type { LibraryFilters } from '@/shared/library/search';
import { useSettings } from '@/shared/services/context';
import { navigate } from '@/shared/navigation/routes';
import type { StudioProps } from '@/shared/studio/contract';
import { Button, Choice, Dialog, PlainInput, Section, Select } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { LessonCard } from '@/shared/ui/LessonCard';
import { ExportDialog } from './Export';
import { CARD, categoryOptions, Check, LINK, originName, PartRow, plural, Problem, useLinks } from './pieces';
import { PAGE, type Shelf, useSession } from './state';

const NO_MARKS = { favorites: [], recent: [] };
const EMPTY: Record<Shelf, string> = {
  all: 'No part matches.',
  favorites: 'No starred part matches. Open a part and tap Star to keep it here.',
  recent: 'Parts you open appear here.',
  mine: 'You have not made or imported a part that matches.',
};

export function Browse({ library, project }: StudioProps & { library: ComponentLibrary }) {
  const session = useSession();
  const { query, shelf, filters, shown } = session;
  const { components, categories, drafts, status, unreadable } = library.store();
  const marks = useSettings((s) => s.settings.library) ?? NO_MARKS;
  const { to, href } = useLinks();
  const [filtering, setFiltering] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inputId = useId();
  // Typing stays quick in a large library; the list may lag a moment behind.
  const wanted = useDeferredValue(query);
  const { matches, notStated } = useMemo(() => {
    const own = shelf === 'mine' ? { sources: ['user', 'kicad', 'imported'] as const } : {};
    const ids = shelf === 'favorites' ? { ids: marks.favorites } : shelf === 'recent' ? { ids: marks.recent } : {};
    return library.search(wanted, { ...own, ...filters, ...ids });
    // `components` and `categories` are what the search reads.
  }, [library, wanted, shelf, filters, marks, components, categories]);
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const count = Object.values(filters).filter((v) => v !== undefined && v !== false).length;
  const inProject = new Set(project?.definitions.map((d) => d.id));

  const start = async () => {
    const draft = await library.startDraft();
    if (draft.ok) navigate(to(`edit-${draft.value}`));
    else setProblem(draft.error);
  };
  return (
    <div className="space-y-4">
      <LessonCard place="library" lessonId="studio:library" />
      <div className="grid grid-cols-2 gap-2">
        <Button look="primary" onClick={start}>
          <Icon name="add" className="size-5" />
          New part
        </Button>
        <a href={href('import')} className="inline-flex min-h-11 items-center justify-center rounded-md bg-raised px-4 hover:bg-line">
          Import
        </a>
      </div>
      <Problem>{problem}</Problem>
      {drafts.length > 0 && (
        <section className={CARD}>
          <h2 className="px-4 pt-3 font-semibold">Unfinished parts</h2>
          <ul className="divide-y divide-line">
            {drafts.map((d) => (
              <li key={d.id}>
                <a href={href(`edit-${d.id}`)} className="flex min-h-12 items-center justify-between gap-3 px-4 py-2 hover:bg-raised">
                  <span>{d.name || 'Unnamed part'}</span>
                  <span className="text-sm text-muted">{d.basedOn ? `Editing version ${d.basedOn.version}` : 'New'}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div>
        <label htmlFor={inputId} className="mb-1 block text-sm text-muted">
          Name, number, maker, word or value such as 100n
        </label>
        <div className="flex gap-2">
          <input id={inputId} type="search" autoComplete="off" value={query} onChange={(e) => session.set({ query: e.target.value })} className="min-h-12 w-full min-w-0 rounded-md border border-line bg-panel px-3 text-base text-ink" />
          <Button onClick={() => setFiltering(true)} label={count ? `Filters, ${count} in use` : 'Filters'} className="min-h-12 shrink-0">
            <Icon name="filter" className="size-5" />
            {count || ''}
          </Button>
        </div>
      </div>
      <Choice
        label="Which parts"
        hideLabel
        value={shelf}
        onChange={(value) => session.set({ shelf: value })}
        options={[
          { value: 'all', label: 'All' },
          { value: 'favorites', label: 'Starred' },
          { value: 'recent', label: 'Recent' },
          { value: 'mine', label: 'Mine' },
        ]}
      />
      <Select label="Category" value={filters.categoryId ?? ''} onChange={(value) => session.set({ filters: { ...filters, categoryId: value || undefined } })} options={[{ value: '', label: 'Every category' }, ...categoryOptions(categories)]} />
      <p role="status" className="text-muted">
        {status === 'loading' || status === 'idle' ? 'Opening the library…' : matches.length ? plural(matches.length, 'part') : EMPTY[shelf]}
        {notStated > 0 && ` ${plural(notStated, 'more part')} ${notStated === 1 ? 'does' : 'do'} not state this property.`}
      </p>
      {status === 'failed' && (
        <div className="space-y-2">
          <Problem>Your own parts could not be read from storage. Built-in parts still work.</Problem>
          <Button onClick={() => void library.start()}>Try again</Button>
        </div>
      )}
      {unreadable > 0 && <p className="text-warn">{plural(unreadable, 'stored item')} could not be read. Nothing was deleted. A newer version of the app may be able to read {unreadable === 1 ? 'it' : 'them'}.</p>}
      {matches.length > 0 && (
        <ul className={`divide-y divide-line overflow-hidden ${CARD}`}>
          {matches.slice(0, shown).map((part) => (
            <li key={part.id}>
              <PartRow part={part} href={href(`part-${part.id}`)} category={[names.get(part.categoryId), inProject.has(part.id) && 'In this project'].filter(Boolean).join(' · ')} end={<CompareBox part={part} />} />
            </li>
          ))}
        </ul>
      )}
      {matches.length > shown && <Button onClick={() => session.set({ shown: shown + PAGE })}>Show {Math.min(PAGE, matches.length - shown)} more</Button>}
      {session.compared.length > 0 && (
        <div className={`sticky bottom-2 flex items-center justify-between gap-3 p-3 ${CARD}`}>
          <span>{plural(session.compared.length, 'part')} chosen</span>
          <span className="flex gap-2">
            <Button onClick={() => session.set({ compared: [] })}>Clear</Button>
            <Button look="primary" disabled={session.compared.length < 2} onClick={() => navigate(to('compare'))}>
              Compare
            </Button>
          </span>
        </div>
      )}
      <Section title="Manage">
        <div className="flex flex-col">
          <a href={href('shapes')} className={LINK}>
            Symbols and footprints
          </a>
          <a href={href('categories')} className={LINK}>
            Categories
          </a>
          <ExportAll library={library} parts={matches} />
        </div>
      </Section>
      <Dialog title="Filters" open={filtering} onClose={() => setFiltering(false)} drawer>
        <Filters library={library} filters={filters} onChange={(next) => session.set({ filters: next })} onDone={() => setFiltering(false)} />
      </Dialog>
    </div>
  );
}

function CompareBox({ part }: { part: ComponentSummary }) {
  const chosen = useSession((s) => s.compared.includes(part.id));
  const toggle = useSession((s) => s.toggleCompared);
  return (
    <label className="relative flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center self-stretch px-3 hover:bg-raised">
      <input type="checkbox" checked={chosen} onChange={() => toggle(part.id)} className="size-5 accent-gold" aria-label={`Compare ${part.name}`} />
    </label>
  );
}

function ExportAll({ library, parts }: { library: ComponentLibrary; parts: readonly ComponentSummary[] }) {
  const own = parts.filter((p) => p.source !== 'builtin');
  const [open, setOpen] = useState(false);
  if (!own.length) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={LINK}>
        Export {plural(own.length, 'listed part')}
      </button>
      <ExportDialog library={library} ids={own.map((p) => p.id)} name="my-library" open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function Filters({ library, filters, onChange, onDone }: { library: ComponentLibrary; filters: LibraryFilters; onChange: (f: LibraryFilters) => void; onDone: () => void }) {
  const { components } = library.store();
  const any = { value: '', label: 'Any' };
  const distinct = (pick: (c: ComponentSummary) => readonly string[]) => [any, ...[...new Set(components.flatMap(pick).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(0, 500).map((v) => ({ value: v, label: v }))];
  const stated = new Set(components.flatMap((c) => c.values.map((v) => v.property)));
  const chosen = filters.value;
  const unit = chosen ? (findProperty(chosen.property)?.unit ?? '') : '';
  return (
    <div className="space-y-4">
      <Select label="Origin" value={filters.sources?.[0] ?? ''} onChange={(v) => onChange({ ...filters, sources: v ? [v as ComponentSummary['source']] : undefined })} options={[any, ...(['builtin', 'user', 'kicad', 'imported'] as const).map((s) => ({ value: s, label: originName(s) }))]} />
      <Select label="Maker" value={filters.manufacturer ?? ''} onChange={(v) => onChange({ ...filters, manufacturer: v || undefined })} options={distinct((c) => [c.manufacturer])} />
      <Select label="Package" value={filters.package ?? ''} onChange={(v) => onChange({ ...filters, package: v || undefined })} options={distinct((c) => c.packages)} />
      <Select label="Tag" value={filters.tag ?? ''} onChange={(v) => onChange({ ...filters, tag: v || undefined })} options={distinct((c) => c.tags)} />
      <Check label="Only manufacturer-verified" checked={filters.verifiedOnly ?? false} onChange={(v) => onChange({ ...filters, verifiedOnly: v || undefined })} />
      <Check label="Only with a 3D model" checked={filters.has3dModel ?? false} onChange={(v) => onChange({ ...filters, has3dModel: v || undefined })} />
      <fieldset className="space-y-3 border-t border-line pt-4">
        <legend className="sr-only">Electrical property</legend>
        <Select
          label="Property"
          value={chosen?.property ?? ''}
          onChange={(property) => onChange({ ...filters, value: property ? { property, limit: chosen?.limit ?? 'recommended' } : undefined })}
          options={[any, ...PROPERTIES.filter((p) => stated.has(p.id)).map((p) => ({ value: p.id, label: p.label }))]}
        />
        {chosen && (
          <>
            <Select label="Kind of figure" value={chosen.limit} onChange={(limit) => onChange({ ...filters, value: { ...chosen, limit } })} options={LIMITS.map((l) => ({ value: l, label: LIMIT_WORDS[l].label }))} />
            <p className="text-sm text-muted">{LIMIT_WORDS[chosen.limit].meaning}</p>
            <div className="grid grid-cols-2 gap-3">
              <Bound key={`low-${chosen.property}`} label={`Reaches at least${unit && ` (${unit})`}`} unit={unit} onChange={(atLeast) => onChange({ ...filters, value: { ...chosen, atLeast } })} />
              <Bound key={`high-${chosen.property}`} label={`Goes down to${unit && ` (${unit})`}`} unit={unit} onChange={(atMost) => onChange({ ...filters, value: { ...chosen, atMost } })} />
            </div>
          </>
        )}
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button onClick={() => onChange({})}>Clear filters</Button>
        <Button look="primary" onClick={onDone}>
          Show parts
        </Button>
      </div>
    </div>
  );
}

function Bound({ label, unit, onChange }: { label: string; unit: string; onChange: (value: number | undefined) => void }) {
  const [text, setText] = useState('');
  const bad = text.trim() !== '' && parseQuantity(text, unit) === null;
  return (
    <div>
      <PlainInput
        label={label}
        value={text}
        onChange={(next) => {
          setText(next);
          onChange(parseQuantity(next, unit) ?? undefined);
        }}
      />
      {bad && <p className="mt-1 text-sm text-danger">Enter a figure such as 3.3 or 200m.</p>}
    </div>
  );
}

