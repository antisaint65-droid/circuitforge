import { useEffect, useMemo, useState } from 'react';
import { type Characteristic, characteristicName, describeRange, LIMIT_WORDS } from '@/shared/components/characteristics';
import type { Pin } from '@/shared/components/model';
import { type PinMap, planDefinitionUpdate } from '@/shared/components/ownership';
import { directionFromType, padNumbersOf, pinDirection } from '@/shared/components/packages';
import { trustOf } from '@/shared/components/provenance';
import { formatLength } from '@/shared/core/units';
import type { ComponentLibrary } from '@/shared/library/library';
import { type ComponentEntry, type LibraryBundle, trustSummary } from '@/shared/library/model';
import { isWebAddress } from '@/shared/library/rules';
import { navigate } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { useSettings } from '@/shared/services/context';
import type { StudioProps } from '@/shared/studio/contract';
import { Button, Choice, ConfirmDialog, Dialog, Section, Select } from '@/shared/ui/controls';
import { Icon } from '@/shared/ui/Icon';
import { LessonCard } from '@/shared/ui/LessonCard';
import { FootprintDrawing, SymbolDrawing } from '@/shared/ui/drawings';
import { ExportDialog } from './Export';
import { ModelView } from './ModelView';
import { BackToList, CARD, LINK, Origin, plural, Problem, Report, SAFE_LINK, Source, trustSentence, typeName, useLinks } from './pieces';

const DIRECTION = { in: 'in', out: 'out', both: 'in and out' } as const;

type Props = StudioProps & { library: ComponentLibrary; id: string };

export function Detail(props: Props) {
  const { library, id, api, project } = props;
  const { components, categories } = library.store();
  const latest = components.find((c) => c.id === id);
  const [version, setVersion] = useState<number | null>(null);
  const [bundle, setBundle] = useState<LibraryBundle | null | 'missing'>(null);
  const [versions, setVersions] = useState<readonly ComponentEntry[]>([]);
  const [unitChosen, setUnit] = useState(1);
  const [symbolChosen, setSymbol] = useState(0);
  const noteRecent = useSettings((s) => s.noteRecentPart);
  useEffect(() => {
    let wanted = true;
    void Promise.all([library.bundle(id, version ?? undefined), library.versions(id)]).then(
      ([found, all]) => {
        if (!wanted) return;
        setBundle(found ?? 'missing');
        setVersions(all);
        if (found) noteRecent(id);
      },
      () => wanted && setBundle('missing'),
    );
    return () => {
      wanted = false;
    };
  }, [library, id, version, latest?.version, noteRecent]);
  const report = useMemo(() => (bundle && bundle !== 'missing' ? library.check(bundle) : null), [library, bundle, categories]);
  const similar = useMemo(() => (bundle && bundle !== 'missing' ? library.duplicatesOf(bundle.definition) : []), [library, bundle, components]);
  const { href } = useLinks();
  if (!bundle) return <p className="text-muted">Opening the part…</p>;
  if (bundle === 'missing') return <BackToList title="This part is not in your library" />;

  const { definition: d, symbols } = bundle;
  const symbol = symbols[symbolChosen] ?? symbols[0];
  const units = symbol ? Math.max(1, ...symbol.pins.map((p) => p.unit)) : 1;
  const unit = Math.min(unitChosen, units);
  const shownVersion = d.version;
  return (
    <div className="space-y-4">
      <BackToList title={d.name}>
        <Favorite id={id} />
      </BackToList>
      <div className="space-y-1">
        {(d.manufacturer || d.partNumber) && <p className="text-lg">{[d.manufacturer, d.partNumber].filter(Boolean).join(' ')}</p>}
        {d.description && <p>{d.description}</p>}
        <p className="flex flex-wrap items-center gap-2 text-muted">
          <Origin source={d.source} />
          <span>{[categories.find((c) => c.id === d.categoryId)?.name, d.subcategory, `version ${shownVersion}`].filter(Boolean).join(' · ')}</span>
        </p>
        <p data-testid="trust">{trustSentence(trustSummary(d))}</p>
      </div>
      {latest && shownVersion !== latest.version && <p className="text-warn">You are looking at an older version. The newest is {latest.version}.</p>}
      <InProject {...props} bundle={bundle} api={api} project={project} />
      <Actions library={library} bundle={bundle} />

      <Section title="Symbol">
        {symbol ? (
          <div className="space-y-3">
            {symbols.length > 1 && <Select label="Drawing" value={String(symbolChosen)} onChange={(v) => setSymbol(Number(v))} options={symbols.map((s, i) => ({ value: String(i), label: d.symbols?.find((x) => x.ref === s.id)?.name ?? s.name }))} />}
            {units > 1 && <Select label="Section" value={String(unit)} onChange={(v) => setUnit(Number(v))} options={Array.from({ length: units }, (_, i) => ({ value: String(i + 1), label: symbol.unitNames?.[i] ?? `Section ${i + 1}` }))} />}
            <SymbolDrawing symbol={symbol} pins={d.pins} unit={unit} className={`max-h-80 p-2 ${CARD}`} />
          </div>
        ) : (
          <p className="text-muted">No symbol. This part cannot be drawn on a schematic yet.</p>
        )}
      </Section>
      <Packages bundle={bundle} api={api} />
      <Section title={plural(d.pins.length, 'pin')}>
        <Source source={d.provenance?.pins} />
        <ul className={`divide-y divide-line ${CARD}`}>
          {d.pins.map((p) => (
            <PinRow key={p.id} pin={p} />
          ))}
        </ul>
      </Section>
      <Ratings definition={d} />
      <Section title="Documents and details">
        {d.datasheets?.length || d.datasheetUrl ? (
          <ul>
            {[...(d.datasheets ?? []), ...(d.datasheetUrl ? [{ title: 'Datasheet', url: d.datasheetUrl }] : [])].map((s, i) => (
              <li key={i}>
                {s.url && isWebAddress(s.url) ? (
                  <a href={s.url} {...SAFE_LINK} className={LINK}>
                    {s.title || 'Datasheet'}
                  </a>
                ) : (
                  s.title
                )}
                {'revision' in s && s.revision && <span className="text-muted">, {s.revision}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No datasheet is listed.</p>
        )}
        {(d.tags?.length ?? 0) > 0 && <p className="mt-2 text-muted">Tags: {d.tags!.join(', ')}</p>}
        {d.fields && (
          <dl className="mt-2 text-muted">
            {Object.entries(d.fields).map(([k, v]) => (
              <div key={k}>
                <dt className="inline">{k}:</dt> <dd className="inline">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {d.specifications.length > 0 && <p className="mt-2 text-muted">Older figures without a checked unit: {d.specifications.map((s) => `${s.name} ${s.value} ${s.unit}`).join('; ')}</p>}
        <Source source={d.provenance?.identity} />
      </Section>
      <Section title="Checks">{report && <Report report={report} />}</Section>
      {similar.length > 0 && (
        <Section title="May be the same part">
          <ul>
            {similar.slice(0, 10).map((s) => (
              <li key={s.id}>
                <a href={href(`part-${s.id}`)} className={LINK}>
                  {s.name}
                </a>{' '}
                <span className="text-muted">{s.reason}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Versions">
        <ul className={`divide-y divide-line ${CARD}`}>
          {versions.toReversed().map((v) => (
            <li key={v.definition.version} className="flex items-center justify-between gap-3 px-4 py-2">
              <span>
                <span className="font-semibold">Version {v.definition.version}</span>
                <span className="block text-sm text-muted">
                  {v.note}, {new Date(v.publishedAt).toLocaleDateString()}
                  {v.copiedFrom && `. Copied from ${v.copiedFrom.id}, version ${v.copiedFrom.version}`}
                </span>
              </span>
              {v.definition.version === shownVersion ? <span className="text-sm text-muted">Shown</span> : <Button label={`Show version ${v.definition.version}`} onClick={() => setVersion(v.definition.version)}>Show</Button>}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function Favorite({ id }: { id: string }) {
  const on = useSettings((s) => s.settings.library?.favorites.includes(id) ?? false);
  const toggle = useSettings((s) => s.toggleFavorite);
  return (
    <button type="button" aria-pressed={on} onClick={() => toggle(id)} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-raised px-4 hover:bg-line aria-pressed:text-gold">
      <Icon name="star" className={`size-5 ${on ? 'fill-current' : ''}`} />
      Star
    </button>
  );
}

function PinRow({ pin }: { pin: Pin }) {
  const direction = pinDirection(pin);
  const facts = [
    typeName(pin.type),
    // Said only when the type leaves it open.
    direction && directionFromType(pin.type) === null && DIRECTION[direction],
    pin.role,
    pin.active && `active ${pin.active}`,
    pin.unit && `section ${pin.unit}`,
    pin.hidden && 'hidden on the symbol',
    pin.voltageRange && `${pin.voltageRange.min} to ${pin.voltageRange.max} V`,
    !pin.required && pin.type !== 'no_connect' && 'may stay unconnected',
  ].filter(Boolean);
  return (
    <li className="flex gap-3 px-4 py-2">
      <span className="min-w-10 shrink-0 font-semibold text-gold tabular-nums">{pin.number}</span>
      <span className="min-w-0">
        <span className="font-semibold" style={pin.active === 'low' ? { textDecoration: 'overline' } : undefined}>
          {pin.name || 'No name'}
        </span>
        <span className="block text-sm text-muted">{facts.join(', ')}</span>
        {pin.function && <span className="block text-sm">{pin.function}</span>}
        {(pin.alternates?.length ?? 0) > 0 && <span className="block text-sm text-muted">Also: {pin.alternates!.join(', ')}</span>}
      </span>
    </li>
  );
}

function Ratings({ definition: d }: { definition: LibraryBundle['definition'] }) {
  const groups = Map.groupBy(d.characteristics ?? [], (c) => c.limit);
  const packageName = (c: Characteristic) => d.packages?.find((p) => p.id === c.packageId)?.name;
  return (
    <Section title="Ratings">
      {groups.size === 0 && <p className="text-muted">No electrical ratings are recorded.</p>}
      <div className="space-y-4">
        {groups.size > 0 && <LessonCard place="library" lessonId="library:ratings" />}
        {(['recommended', 'absolute_maximum', 'characteristic', 'nominal'] as const).map((limit) => {
          const list = groups.get(limit);
          if (!list) return null;
          return (
            <div key={limit}>
              <h3 className="font-semibold">{LIMIT_WORDS[limit].label}</h3>
              <p className="text-sm text-muted">{LIMIT_WORDS[limit].meaning}</p>
              <ul className={`mt-2 divide-y divide-line px-4 ${CARD}`}>
                {list.map((c, i) => (
                  <li key={i} className="pt-2">
                    <div className="flex flex-wrap justify-between gap-x-4">
                      <span>{characteristicName(c)}</span>
                      <span className="font-semibold">{describeRange(c)}</span>
                    </div>
                    {(c.conditions || c.packageId) && <p className="text-sm text-muted">{[packageName(c), c.conditions].filter(Boolean).join('. ')}</p>}
                    <Source source={c.provenance} />
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function Packages({ bundle: { definition: d, footprints }, api }: { bundle: LibraryBundle } & Pick<StudioProps, 'api'>) {
  const packages = d.packages ?? [];
  const [chosen, setChosen] = useState(packages[0]?.id ?? '');
  const p = packages.find((x) => x.id === chosen) ?? packages[0];
  if (!p) {
    return (
      <Section title="Package">
        <p className="text-muted">No package or footprint yet, so this part cannot go on a board.{d.footprintRef && ` It names "${d.footprintRef}", which is not in the library.`}</p>
      </Section>
    );
  }
  const footprint = footprints.find((f) => f.id === p.footprintRef) ?? null;
  const mapped = d.pins.filter((pin) => p.pads && Object.hasOwn(p.pads, pin.id));
  return (
    <Section title={packages.length > 1 ? 'Packages' : 'Package'}>
      <div className="space-y-3">
        {packages.length > 1 ? packages.length < 4 ? <Choice label="Package" hideLabel value={p.id} onChange={setChosen} options={packages.map((x) => ({ value: x.id, label: x.name }))} /> : <Select label="Package" value={p.id} onChange={setChosen} options={packages.map((x) => ({ value: x.id, label: x.name }))} /> : <p className="font-semibold">{p.name}</p>}
        {p.partNumber && <p className="text-muted">Ordered as {p.partNumber}</p>}
        {footprint ? (
          <>
            <FootprintDrawing footprint={footprint} className="max-h-96 rounded-lg" />
            <LessonCard place="library" lessonId="library:footprint" />
            <p className="text-muted">
              {footprint.name}, {plural(footprint.pads.length, 'pad')}
            </p>
            <Source source={footprint.provenance} />
          </>
        ) : (
          <p className="text-warn">{p.footprintRef ? `It names the footprint "${p.footprintRef}", which is not in the library. Import that footprint, then edit this part and choose it under Packages.` : 'No footprint for this package.'}</p>
        )}
        {mapped.length > 0 && <p className="text-muted">Pads that differ from the pin number: {mapped.map((pin) => `${pin.name || pin.number} on ${padNumbersOf(pin, p).join(' and ')}`).join('; ')}</p>}
        {p.body && (
          <div>
            <p>
              Body {formatLength(p.body.length, 'mm')} × {formatLength(p.body.width, 'mm')}
              {p.body.height !== undefined && `, ${formatLength(p.body.height, 'mm')} high`}
            </p>
            <Source source={p.body.provenance} />
          </div>
        )}
        {(p.models ?? []).map((m) => (
          <div key={m.id} className={`space-y-2 p-4 ${CARD}`}>
            <h3 className="font-semibold">3D model: {m.name}</h3>
            <p className="text-sm text-muted">{m.accuracy === 'exact' ? (trustOf(m.provenance) === 'verified' ? 'Checked against the manufacturer document.' : 'Said to be exact, but nobody has checked that here.') : m.accuracy === 'approximate' ? 'Approximate. Do not use it to judge clearances.' : 'Accuracy unknown. Do not use it to judge clearances.'}</p>
            <ModelView api={api} model={m} footprint={footprint} />
            <Source source={m.provenance} />
          </div>
        ))}
      </div>
    </Section>
  );
}

function Actions({ library, bundle: { definition: d } }: { library: ComponentLibrary; bundle: LibraryBundle }) {
  const { to } = useLinks();
  const forget = useSettings((s) => s.forgetPart);
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState<'delete' | 'export' | null>(null);
  const builtin = d.source === 'builtin';
  const begin = async (as: 'edit' | 'copy') => {
    const draft = await library.startDraft({ id: d.id, version: d.version, as });
    if (draft.ok) navigate(to(`edit-${draft.value}`));
    else setProblem(draft.error);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {!builtin && <Button onClick={() => begin('edit')}>Edit</Button>}
        <Button onClick={() => begin('copy')}>Make a copy</Button>
        <Button onClick={() => setAsking('export')}>Export</Button>
        {!builtin && (
          <Button look="quiet" onClick={() => setAsking('delete')}>
            Delete
          </Button>
        )}
      </div>
      {builtin && <p className="text-sm text-muted">Built-in parts cannot be changed. Make a copy to adapt one.</p>}
      <Problem>{problem}</Problem>
      <ExportDialog library={library} ids={[d.id]} name={d.name} open={asking === 'export'} onClose={() => setAsking(null)} />
      <ConfirmDialog
        title={`Delete ${d.name}?`}
        body="Every version is deleted from the library, and this cannot be undone. Projects that use the part keep their own copy."
        confirm="Delete"
        danger
        open={asking === 'delete'}
        onClose={() => setAsking(null)}
        onConfirm={async () => {
          const done = await library.remove(d.id);
          if (!done.ok) return setProblem(done.error);
          forget(d.id);
          navigate(to());
        }}
      />
    </div>
  );
}

/** What the open project has, and what choosing this version would mean for it. */
function InProject({ bundle, api, project }: { bundle: LibraryBundle } & Pick<StudioProps, 'api'> & { project: ProjectDocument | null }) {
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const { definition: d } = bundle;
  if (!project) return <p className="text-muted">Open a project to use this part in it.</p>;
  const own = project.definitions.find((x) => x.id === d.id);
  const placed = project.components.filter((c) => c.definitionId === d.id).map((c) => c.reference);
  const run = (result: ReturnType<typeof api.execute>, text: string) => setMessage(result.ok ? { text, bad: false } : { text: [result.error.message, ...result.error.details].join(' '), bad: true });
  return (
    <div className={`space-y-2 p-4 ${CARD}`} data-testid="in-project">
      <p>
        {!own
          ? `Not used in ${project.name}.`
          : `${project.name} has version ${own.version}${placed.length ? `, placed as ${placed.join(', ')}` : ', not placed yet'}.`}
      </p>
      <div className="flex flex-wrap gap-2">
        {!own && (
          <Button look="primary" onClick={() => run(api.execute({ type: 'definition.add', ...bundle }), 'Added. The Schematic Studio will place it once it is built.')}>
            Add to project
          </Button>
        )}
        {own && own.version !== d.version && (
          <Button look="primary" onClick={() => setReviewing(true)}>
            Review the change to version {d.version}
          </Button>
        )}
        {own && !placed.length && <Button onClick={() => run(api.execute({ type: 'definition.remove', definitionId: d.id }), 'Removed from the project.')}>Remove from project</Button>}
      </div>
      {message && (
        <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'text-danger' : 'text-muted'}>
          {message.text}
        </p>
      )}
      <Dialog title={`Change to version ${d.version}`} open={reviewing} onClose={() => setReviewing(false)}>
        <UpdateReview
          bundle={bundle}
          project={project}
          onApply={(pinMap) => {
            run(api.execute({ type: 'definition.update', ...bundle, pinMap }), `${project.name} now has version ${d.version}. Undo takes it back.`);
            setReviewing(false);
          }}
        />
      </Dialog>
    </div>
  );
}

function UpdateReview({ bundle: { definition: d }, project, onApply }: { bundle: LibraryBundle; project: ProjectDocument; onApply: (map: PinMap) => void }) {
  const [map, setMap] = useState<Record<string, string>>({});
  const plan = planDefinitionUpdate(project, d);
  if (!plan.ok) return <Problem>{plan.error}</Problem>;
  const { affectedInstanceIds, changedPins, unmappedPinIds, fromVersion } = plan.value;
  const old = project.definitions.find((x) => x.id === d.id)!;
  const names = project.components.filter((c) => affectedInstanceIds.includes(c.id)).map((c) => c.reference);
  return (
    <div className="space-y-4">
      <p>
        From version {fromVersion}. {names.length ? `This changes ${names.join(', ')}.` : 'No placed part is affected.'}
      </p>
      {changedPins.length > 0 && (
        <div>
          <p className="font-semibold">Pins that change. Check them against the datasheet:</p>
          <ul className="text-muted">
            {changedPins.map(({ before, after }) => (
              <li key={before.id}>
                {before.number} {before.name} ({typeName(before.type)}) becomes {after.number} {after.name} ({typeName(after.type)})
              </li>
            ))}
          </ul>
        </div>
      )}
      {unmappedPinIds.length > 0 && (
        <div className="space-y-2">
          <p className="text-warn">These connected pins are gone in the new version. Say where each connection goes.</p>
          {unmappedPinIds.map((id) => {
            const pin = old.pins.find((p) => p.id === id);
            return <Select key={id} label={`${pin?.number} ${pin?.name}`} value={map[id] ?? ''} onChange={(to) => setMap({ ...map, [id]: to })} options={[{ value: '', label: 'Choose' }, ...d.pins.map((p) => ({ value: p.id, label: `${p.number} ${p.name}` }))]} />;
          })}
        </div>
      )}
      {!changedPins.length && !unmappedPinIds.length && <p>No pin changes its number, name or type. Ratings, drawings or the footprint may differ.</p>}
      <div className="flex justify-end">
        <Button look="primary" disabled={unmappedPinIds.some((id) => !map[id])} onClick={() => onApply(map)}>
          Use version {d.version}
        </Button>
      </div>
    </div>
  );
}
