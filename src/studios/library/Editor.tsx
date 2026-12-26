import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentDefinition } from '@/shared/components/model';
import { sameData } from '@/shared/core/immutable';
import type { ComponentLibrary } from '@/shared/library/library';
import { makeBoxSymbol } from '@/shared/library/makers';
import type { PartDraft } from '@/shared/library/model';
import { navigate } from '@/shared/navigation/routes';
import type { StudioProps } from '@/shared/studio/contract';
import { LessonCard } from '@/shared/ui/LessonCard';
import { Button, ConfirmDialog, PlainInput, Select, TextField } from '@/shared/ui/controls';
import { SourceFields } from './fields';
import { PackagesTab } from './PackagesTab';
import { BackToList, CARD, categoryOptions, Problem, Report, useLinks } from './pieces';
import { PinsTab } from './PinsTab';
import { RatingsTab } from './RatingsTab';
import { SymbolTab } from './SymbolTab';

export interface TabProps {
  draft: PartDraft;
  /** Applies a change and keeps it in the database at once. */
  change: (edit: (draft: PartDraft) => PartDraft) => void;
  library: ComponentLibrary;
}
const TABS = ['Basics', 'Pins', 'Symbol', 'Packages', 'Ratings', 'Publish'] as const;

export const editDefinition = (change: TabProps['change']) => (next: Partial<ComponentDefinition>) => change((d) => ({ ...d, definition: { ...d.definition, ...next } }));

export function Editor({ library, id, api }: StudioProps & { library: ComponentLibrary; id: string }) {
  const [draft, setDraft] = useState<PartDraft | null | 'missing'>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>('Basics');
  const [problem, setProblem] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const { to } = useLinks();
  const latest = useRef<PartDraft | null>(null);
  useEffect(() => {
    let wanted = true;
    void library.draft(id).then(
      (found) => {
        if (!wanted) return;
        latest.current = found;
        setDraft(found ?? 'missing');
      },
      () => wanted && setDraft('missing'),
    );
    return () => {
      wanted = false;
    };
  }, [library, id]);

  const change = useCallback(
    (edit: (d: PartDraft) => PartDraft) => {
      const before = latest.current;
      if (!before) return;
      let next = edit(before);
      // While the symbol is still the automatic box, it follows the pins.
      if (next.definition.pins !== before.definition.pins && isAutomatic(before)) next = withBox(next);
      latest.current = next;
      setDraft(next);
      void library.saveDraft(next).then((r) => setProblem(r.ok ? null : `This change is on screen but not saved. ${r.error}`));
    },
    [library],
  );
  const report = useMemo(() => (draft && draft !== 'missing' ? library.checkDraft(draft) : null), [library, draft]);

  if (!draft) return <p className="text-muted">Opening the draft…</p>;
  if (draft === 'missing') {
    return (
      <div className="space-y-2">
        <BackToList title="This draft is gone" />
        <p className="text-muted">It was published or discarded.</p>
      </div>
    );
  }
  const props: TabProps = { draft, change, library };
  return (
    <div className="space-y-4">
      <BackToList title={draft.definition.name || 'New part'}>
        <span className="flex min-h-11 items-center text-sm text-muted">{draft.basedOn ? `Will become version ${draft.basedOn.version + 1}` : 'New part'}. Kept as you go.</span>
      </BackToList>
      <Problem>{problem}</Problem>
      <div role="group" aria-label="Parts of the entry" className="-mx-4 flex overflow-x-auto border-b border-line px-4">
        {TABS.map((name) => (
          <button key={name} type="button" aria-pressed={name === tab} onClick={() => setTab(name)} className="min-h-11 shrink-0 border-b-2 border-transparent px-3 text-muted aria-pressed:border-gold aria-pressed:text-ink">
            {name}
            {name === 'Publish' && report!.counts.error > 0 && <span className="ml-1 text-danger">{report!.counts.error}</span>}
          </button>
        ))}
      </div>
      {tab === 'Basics' && <Basics {...props} />}
      {tab === 'Pins' && <PinsTab {...props} />}
      {tab === 'Symbol' && <SymbolTab {...props} />}
      {tab === 'Packages' && <PackagesTab {...props} api={api} />}
      {tab === 'Ratings' && <RatingsTab {...props} />}
      {tab === 'Publish' && <Publish {...props} report={report!} onDiscard={() => setDiscarding(true)} />}
      <ConfirmDialog
        title="Discard this draft?"
        body={draft.basedOn ? 'The published version stays as it is.' : 'Everything entered here is lost.'}
        confirm="Discard"
        danger
        open={discarding}
        onClose={() => setDiscarding(false)}
        onConfirm={async () => {
          const done = await library.discardDraft(draft.id);
          if (done.ok) navigate(to());
          else setProblem(done.error);
        }}
      />
    </div>
  );
}

/** True when there is no symbol yet, or the only one is what the pins alone would draw. */
function isAutomatic({ definition, symbols }: PartDraft): boolean {
  if (!symbols.length) return true;
  if (symbols.length > 1) return false;
  const { pins, graphics, width, height } = symbols[0]!;
  return sameData({ pins, graphics, width, height }, makeBoxSymbol(definition.pins));
}
export function withBox(draft: PartDraft): PartDraft {
  if (!draft.definition.pins.length) return { ...draft, symbols: [], definition: { ...draft.definition, symbols: [] } };
  const shape = makeBoxSymbol(draft.definition.pins);
  const [own] = draft.symbols;
  if (own) return { ...draft, symbols: [{ ...own, ...shape }, ...draft.symbols.slice(1)] };
  const id = `sym-${draft.id}@1`;
  return { ...draft, symbols: [{ id, version: 1, name: draft.definition.name || 'Symbol', source: 'user', ...shape }], definition: { ...draft.definition, symbols: [{ ref: id, name: 'Box' }] } };
}

function Basics({ draft: { definition: d }, change, library }: TabProps) {
  const { categories } = library.store();
  const set = editDefinition(change);
  /** Clears an optional field instead of storing an empty text. */
  const text = (key: 'manufacturer' | 'partNumber' | 'subcategory') => (value: string) =>
    change((p) => {
      const { [key]: _old, ...rest } = p.definition;
      return { ...p, definition: { ...rest, ...(value.trim() && { [key]: value.trim() }) } };
    });
  const similar = library.duplicatesOf(d);
  return (
    <div className="space-y-4">
      <TextField label="Name" value={d.name} onCommit={(name) => set({ name: name.trim() })} />
      {similar.length > 0 && <p className="text-warn">May already be in the library: {similar.slice(0, 3).map((s) => `${s.name} (${s.reason.replace(/\.$/, '').toLowerCase()})`).join(', ')}.</p>}
      <TextField label="Description" value={d.description} onCommit={(description) => set({ description })} />
      <TextField label="Manufacturer (optional)" value={d.manufacturer ?? ''} onCommit={text('manufacturer')} />
      <TextField label="Manufacturer part number (optional)" value={d.partNumber ?? ''} onCommit={text('partNumber')} />
      <Select
        label="Category"
        value={d.categoryId ?? ''}
        onChange={(categoryId) => {
          const before = categories.find((c) => c.id === d.categoryId)?.prefix ?? 'U';
          const after = categories.find((c) => c.id === categoryId)?.prefix;
          // The letters follow the category until someone types their own.
          set({ categoryId, ...(after && d.referencePrefix === before && { referencePrefix: after }) });
        }}
        options={[...(d.categoryId ? [] : [{ value: '', label: 'Choose' }]), ...categoryOptions(categories)]}
      />
      <TextField label="Subcategory (optional)" value={d.subcategory ?? ''} onCommit={text('subcategory')} />
      <TextField label="Reference letters" value={d.referencePrefix} hint="R for resistors, U for chips. They become R1, U1." onCommit={(referencePrefix) => set({ referencePrefix: referencePrefix.trim() })} />
      <TextField label="Tags, separated by commas" value={(d.tags ?? []).join(', ')} onCommit={(value) => set({ tags: [...new Set(value.split(',').map((t) => t.trim()).filter(Boolean))] })} />
      <div className={`space-y-4 p-4 ${CARD}`}>
        <h3 className="font-semibold">Datasheet</h3>
        <TextField label="Title and number" value={d.datasheets?.[0]?.title ?? ''} onCommit={(title) => set({ datasheets: sheets(d, { title }) })} />
        <TextField label="Web address" value={d.datasheets?.[0]?.url ?? ''} onCommit={(url) => set({ datasheets: sheets(d, { url: url.trim() }) })} />
        <TextField label="Revision or date" value={d.datasheets?.[0]?.revision ?? ''} onCommit={(revision) => set({ datasheets: sheets(d, { revision: revision.trim() }) })} />
      </div>
      <LessonCard place="library" lessonId="library:source" />
      <details className={`px-4 ${CARD}`}>
        <summary className="flex min-h-12 items-center">Where the name and number came from</summary>
        <div className="pb-4">
          <SourceFields value={d.provenance?.identity} onChange={(identity) => set({ provenance: { ...d.provenance, identity } })} />
        </div>
      </details>
    </div>
  );
}

function sheets(d: ComponentDefinition, change: { title?: string; url?: string; revision?: string }): ComponentDefinition['datasheets'] {
  const [first, ...rest] = d.datasheets ?? [];
  const { title, url, revision } = { title: '', url: '', revision: '', ...first, ...change };
  const next = title.trim() || url || revision ? [{ title: title.trim() || 'Datasheet', ...(url && { url }), ...(revision && { revision }) }] : [];
  return [...next, ...rest];
}

function Publish({ draft, library, report, onDiscard }: TabProps & { report: ReturnType<ComponentLibrary['check']>; onDiscard: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { to } = useLinks();
  const errors = report.counts.error;
  return (
    <div className="space-y-4">
      <PlainInput label={draft.basedOn ? 'What changed' : 'Note for this version (optional)'} value={note} onChange={setNote} />
      <p className="text-sm text-muted">A published version never changes. Editing later makes the next version, and projects keep the one they have until you update them.</p>
      <Problem>{problem}</Problem>
      <div className="flex flex-wrap gap-2">
        <Button
          look="primary"
          disabled={busy || errors > 0}
          onClick={async () => {
            setBusy(true);
            const done = await library.publish(draft, note);
            setBusy(false);
            if (done.ok) navigate(to(`part-${done.value.id}`));
            else setProblem(done.error);
          }}
        >
          {errors ? 'Fix the errors to publish' : draft.basedOn ? `Publish version ${draft.basedOn.version + 1}` : 'Add to library'}
        </Button>
        <Button look="quiet" onClick={onDiscard}>
          Discard draft
        </Button>
      </div>
      <Report report={report} />
    </div>
  );
}
