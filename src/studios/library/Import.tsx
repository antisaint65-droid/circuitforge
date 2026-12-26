import { useMemo, useRef, useState } from 'react';
import { IMPORT_EXTENSIONS, IMPORT_LIMITS } from '@/shared/library/exchange';
import type { ComponentLibrary, ImportItem } from '@/shared/library/library';
import { navigate } from '@/shared/navigation/routes';
import { Button, Section, Select } from '@/shared/ui/controls';
import { BackToList, CARD, categoryOptions, Notes, plural, Problem, Report, useLinks } from './pieces';
import { PAGE, useSession } from './state';

export function Import({ library }: { library: ComponentLibrary }) {
  const { plan, set } = useSession();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { to } = useLinks();

  const read = async (files: File[]) => {
    setProblem(null);
    if (files.length > IMPORT_LIMITS.files) return setProblem(`Choose at most ${IMPORT_LIMITS.files} files at once.`);
    // Checked before reading, so a huge file never reaches memory.
    const large = files.find((f) => f.size > IMPORT_LIMITS.fileBytes);
    if (large || files.reduce((n, f) => n + f.size, 0) > IMPORT_LIMITS.fileBytes * 2) return setProblem(`Choose less at once. One file may be up to ${IMPORT_LIMITS.fileBytes / 1024 / 1024} MB, and all of them up to ${(IMPORT_LIMITS.fileBytes * 2) / 1024 / 1024} MB.`);
    setBusy('reading');
    try {
      set({ plan: await library.planImport(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() })))) });
    } catch {
      setProblem('The files could not be read. Nothing was changed.');
    }
    setBusy(null);
  };

  if (plan) return <Review library={library} onProblem={setProblem} problem={problem} busy={busy === 'saving'} setBusy={(b) => setBusy(b ? 'saving' : null)} done={() => { set({ plan: null, shelf: 'mine', query: '', filters: {} }); navigate(to()); }} />;
  return (
    <div className="space-y-4">
      <BackToList title="Import parts" />
      <p>Choose one or more files. You will see what is in them before anything is added.</p>
      <dl className={`divide-y divide-line px-4 ${CARD}`}>
        {[
          ['.kicad_sym', 'KiCad symbol libraries, from KiCad 6 or later'],
          ['.kicad_mod', 'KiCad footprints. Choose them together with their symbols and they are joined by name'],
          ['.cflib.json', 'CircuitForge libraries, with ratings, sources and 3D models'],
        ].map(([type, what]) => (
          <div key={type} className="py-3">
            <dt className="font-semibold">{type}</dt>
            <dd className="text-muted">{what}</dd>
          </div>
        ))}
      </dl>
      <input
        ref={picker}
        type="file"
        multiple
        // Phones hide files with unknown endings when a filter is set, so the check happens after choosing.
        className="sr-only"
        aria-label="Library files"
        tabIndex={-1}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void read(files);
        }}
      />
      <Button look="primary" disabled={busy !== null} onClick={() => picker.current?.click()}>
        {busy ? 'Reading and checking…' : 'Choose files'}
      </Button>
      <Problem>{problem}</Problem>
      <p className="text-sm text-muted">Files are read on this device and never run. Other formats are refused, including {IMPORT_EXTENSIONS.length ? 'whole KiCad projects and KiCad 5 libraries' : ''}.</p>
    </div>
  );
}

function Review(props: { library: ComponentLibrary; problem: string | null; onProblem: (p: string | null) => void; busy: boolean; setBusy: (b: boolean) => void; done: () => void }) {
  const { library, busy } = props;
  const plan = useSession((s) => s.plan)!;
  const set = useSession((s) => s.set);
  const fresh = useMemo(() => [...plan.parts, ...plan.footprints].filter((p) => p.status === 'new').map((p) => p.key), [plan]);
  // A likely duplicate is left for the person to choose; everything else starts chosen.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(fresh.filter((key) => !plan.parts.find((p) => p.key === key)?.duplicates.some((d) => d.kind === 'same_number'))));
  const [shown, setShown] = useState(PAGE);
  const [category, setCategory] = useState('');
  const { categories } = library.store();
  const loose = plan.parts.filter((p) => chosen.has(p.key) && !p.bundle.definition.categoryId).length;
  const toggle = (key: string) => setChosen((c) => new Set(c.has(key) ? [...c].filter((k) => k !== key) : [...c, key]));
  const refused = plan.parts.filter((p) => p.status === 'refused').length + plan.footprints.filter((f) => f.status === 'refused').length;
  const same = plan.parts.filter((p) => p.status === 'same').length;
  const accept = async () => {
    props.setBusy(true);
    props.onProblem(null);
    const result = await library.acceptImport(plan, chosen, category || undefined);
    props.setBusy(false);
    if (result.ok) props.done();
    else props.onProblem(result.error);
  };
  return (
    <div className="space-y-4">
      <BackToList title="Review the import" />
      <p role="status">
        {[plural(fresh.length, 'item') + ' can be added', refused && `${refused} ${refused === 1 ? 'has' : 'have'} errors and cannot`, same && `${same} ${same === 1 ? 'is' : 'are'} already here`].filter(Boolean).join('. ')}.
      </p>
      {plan.notes.length > 0 && (
        <details open={plan.notes.length < 6} className={`px-4 ${CARD}`}>
          <summary className="flex min-h-12 items-center text-warn">{plural(plan.notes.length, 'note')} about what was changed or left out</summary>
          <Notes notes={plan.notes} />
        </details>
      )}
      {loose > 0 && <Select label={`Category for ${plural(loose, 'part')} without one`} value={category} onChange={setCategory} options={[{ value: '', label: 'Leave empty' }, ...categoryOptions(categories)]} />}
      <div className="flex flex-wrap gap-2">
        <Button look="primary" disabled={busy || chosen.size === 0} onClick={accept}>
          {busy ? 'Adding…' : `Add ${plural(chosen.size, 'item')}`}
        </Button>
        <Button disabled={busy} onClick={() => setChosen(new Set(chosen.size === fresh.length ? [] : fresh))}>
          {chosen.size === fresh.length ? 'Choose none' : 'Choose all'}
        </Button>
        <Button disabled={busy} onClick={() => { props.onProblem(null); set({ plan: null }); }}>
          Cancel
        </Button>
      </div>
      <Problem>{props.problem}</Problem>
      {plan.parts.length > 0 && (
        <Section title={`Parts (${plan.parts.length})`}>
          <ul className={`divide-y divide-line ${CARD}`}>
            {plan.parts.slice(0, shown).map((p) => (
              <Item key={p.key} name={p.bundle.definition.name} detail={[p.bundle.definition.manufacturer, p.bundle.definition.partNumber, plural(p.bundle.definition.pins.length, 'pin'), p.bundle.footprints.length ? 'with footprint' : 'no footprint'].filter(Boolean).join(' · ')} item={p} chosen={chosen.has(p.key)} onToggle={() => toggle(p.key)} />
            ))}
          </ul>
        </Section>
      )}
      {plan.footprints.length > 0 && (
        <Section title={`Footprints (${plan.footprints.length})`}>
          <ul className={`divide-y divide-line ${CARD}`}>
            {plan.footprints.slice(0, shown).map((f) => (
              <Item key={f.key} name={f.footprint.name} detail={plural(f.footprint.pads.length, 'pad')} item={{ ...f, duplicates: [] }} chosen={chosen.has(f.key)} onToggle={() => toggle(f.key)} />
            ))}
          </ul>
        </Section>
      )}
      {Math.max(plan.parts.length, plan.footprints.length) > shown && <Button onClick={() => setShown(shown + PAGE)}>Show more</Button>}
    </div>
  );
}

function Item({ name, detail, item, chosen, onToggle }: { name: string; detail: string; item: Pick<ImportItem, 'status' | 'report' | 'duplicates'>; chosen: boolean; onToggle: () => void }) {
  const { counts } = item.report;
  const found = counts.error + counts.warning;
  return (
    <li className="px-4 py-2">
      <label className="relative flex min-h-11 items-center gap-3">
        <input type="checkbox" checked={chosen} disabled={item.status !== 'new'} onChange={onToggle} className="size-5 shrink-0 accent-gold" />
        <span className="min-w-0">
          <span className="block font-semibold">{name || 'Unnamed'}</span>
          <span className="block text-sm text-muted">{detail}</span>
        </span>
      </label>
      {item.status === 'same' && <p className="text-sm text-muted">Already in your library, unchanged.</p>}
      {item.duplicates.slice(0, 3).map((d) => (
        <p key={d.id} className="text-sm text-warn">
          May be the same as {d.name}. {d.reason}
        </p>
      ))}
      {found > 0 && (
        <details>
          <summary className={`flex min-h-11 items-center text-sm ${counts.error ? 'text-danger' : 'text-warn'}`}>{[counts.error && plural(counts.error, 'error'), counts.warning && plural(counts.warning, 'warning')].filter(Boolean).join(', ')}</summary>
          <Report report={item.report} />
        </details>
      )}
    </li>
  );
}
