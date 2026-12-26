import { useRef, useState } from 'react';
import type { PartModel, PartPackage } from '@/shared/components/model';
import { padNumbersOf } from '@/shared/components/packages';
import { newId } from '@/shared/core/id';
import { formatLength, mm } from '@/shared/core/units';
import type { EngineeringApi } from '@/shared/engineering/api';
import { type FootprintPlan, makeFootprint, planProblem } from '@/shared/library/makers';
import { MAX_MODEL_BYTES } from '@/shared/library/model3d';
import type { Footprint, Pad } from '@/shared/shapes/model';
import { Button, Dialog, Section, Select, TextField } from '@/shared/ui/controls';
import { FootprintDrawing } from '@/shared/ui/drawings';
import type { TabProps } from './Editor';
import { MmField, SourceFields } from './fields';
import { GraphicsEditor } from './GraphicsEditor';
import { ModelView } from './ModelView';
import { CARD, Check, plural, Problem } from './pieces';
import { ShapePicker } from './SymbolTab';
import { clean } from './pins';

type Props = TabProps & { api: EngineeringApi };

export function PackagesTab(props: Props) {
  const { draft, change } = props;
  const packages = draft.definition.packages ?? [];
  const [chosen, setChosen] = useState(packages[0]?.id ?? '');
  const p = packages.find((x) => x.id === chosen) ?? packages[0];
  const add = () => {
    const id = newId('pkg');
    change((x) => ({ ...x, definition: { ...x.definition, packages: [...(x.definition.packages ?? []), { id, name: packages.length ? `Package ${packages.length + 1}` : 'Package' }] } }));
    setChosen(id);
  };
  return (
    <div className="space-y-4">
      {packages.length > 1 && <Select label="Package" value={p!.id} onChange={setChosen} options={packages.map((x, i) => ({ value: x.id, label: i ? x.name : `${x.name} (default)` }))} />}
      {p ? <PackageForm key={p.id} {...props} pack={p} /> : <p className="text-muted">A package says which footprint the part has and which pad each pin reaches.</p>}
      <Button look={p ? 'secondary' : 'primary'} onClick={add}>
        {p ? 'Add another package' : 'Add a package'}
      </Button>
    </div>
  );
}

function PackageForm({ draft, change, library, api, pack: p }: Props & { pack: PartPackage }) {
  const { definition: d } = draft;
  const [open, setOpen] = useState<'make' | 'choose' | 'pads' | null>(null);
  const footprint = draft.footprints.find((f) => f.id === p.footprintRef) ?? null;
  const set = (next: Partial<PartPackage>) => change((x) => ({ ...x, definition: { ...x.definition, packages: x.definition.packages!.map((k) => (k.id === p.id ? clean({ ...k, ...next }) : k)) } }));
  /** The old footprint leaves the draft unless another package still names it. */
  const fit = (shape: Footprint) =>
    change((x) => {
      const packages = x.definition.packages!.map((k) => (k.id === p.id ? { ...k, footprintRef: shape.id } : k));
      const used = new Set(packages.map((k) => k.footprintRef));
      return { ...x, footprints: [...x.footprints.filter((f) => f.id !== shape.id && used.has(f.id)), shape], definition: { ...x.definition, packages } };
    });
  const editShape = (next: Partial<Footprint>) => footprint && change((x) => ({ ...x, footprints: x.footprints.map((f) => (f.id === footprint.id ? { ...clean({ ...f, ...next }), pads: next.pads ?? f.pads } : f)) }));
  const pads = new Set(footprint?.pads.map((x) => x.number));
  const lost = footprint ? d.pins.filter((pin) => pin.type !== 'no_connect' && !padNumbersOf(pin, p).some((n) => pads.has(n))) : [];
  return (
    <div className="space-y-4">
      <TextField label="Package name" value={p.name} hint="As the datasheet writes it, such as SOIC-8" onCommit={(name) => set({ name: name.trim() })} />
      <TextField label="Orderable number for this package (optional)" value={p.partNumber ?? ''} onCommit={(v) => set({ partNumber: v.trim() || undefined })} />
      {footprint ? (
        <>
          <FootprintDrawing footprint={footprint} className="max-h-96 rounded-lg" />
          <p className="text-muted">
            {footprint.name}, {plural(footprint.pads.length, 'pad')}
          </p>
          {lost.length > 0 && <p className="text-danger">No pad for pin {lost.map((x) => x.number).join(', ')}.</p>}
        </>
      ) : (
        <p className="text-muted">{p.footprintRef ? `Names "${p.footprintRef}", which is not in the library.` : 'No footprint yet.'}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button look={footprint ? 'secondary' : 'primary'} onClick={() => setOpen('make')}>
          Make a footprint
        </Button>
        <Button onClick={() => setOpen('choose')}>Use one from the library</Button>
        {d.pins.length > 0 && footprint && <Button onClick={() => setOpen('pads')}>Match pins to pads</Button>}
      </div>
      {footprint && (
        <>
          <Section title="Pads">
            <PadsEditor footprint={footprint} onChange={(next) => editShape({ pads: next })} />
          </Section>
          <Section title="Outlines and marks">
            <GraphicsEditor kind="footprint" graphics={footprint.graphics ?? []} onChange={(graphics) => editShape({ graphics })} />
          </Section>
          <details className={`px-4 ${CARD}`}>
            <summary className="flex min-h-12 items-center">Footprint name, margins and source</summary>
            <div className="space-y-4 pb-4">
              <TextField label="Footprint name" value={footprint.name} validate={(v) => (v.trim() ? null : 'Enter a name.')} onCommit={(name) => editShape({ name: name.trim() })} />
              <MmField label="Solder mask margin" value={footprint.maskMargin} hint="Empty means the board's own setting." onCommit={(maskMargin) => editShape({ maskMargin })} onClear={() => editShape({ maskMargin: undefined })} />
              <MmField label="Paste margin" value={footprint.pasteMargin} hint="Negative makes the paste smaller than the pad." onCommit={(pasteMargin) => editShape({ pasteMargin })} onClear={() => editShape({ pasteMargin: undefined })} />
              <SourceFields value={footprint.provenance} onChange={(provenance) => editShape({ provenance })} />
            </div>
          </details>
        </>
      )}
      <details className={`px-4 ${CARD}`}>
        <summary className="flex min-h-12 items-center">Body size</summary>
        <div className="space-y-4 pb-4">
          <MmField label="Length" value={p.body?.length} positive onCommit={(length) => set({ body: { width: length, provenance: { basis: 'user' }, ...p.body, length } })} />
          <MmField label="Width" value={p.body?.width} positive onCommit={(width) => set({ body: { length: width, provenance: { basis: 'user' }, ...p.body, width } })} />
          <MmField label="Height (optional)" value={p.body?.height} positive onCommit={(height) => p.body && set({ body: { ...p.body, height } })} onClear={() => p.body && set({ body: clean({ ...p.body, height: undefined }) })} />
          {p.body && <SourceFields value={p.body.provenance} onChange={(provenance) => set({ body: { ...p.body!, provenance } })} />}
          {p.body && <Button onClick={() => set({ body: undefined })}>Clear the size</Button>}
        </div>
      </details>
      <Section title="3D model">
        <Models pack={p} footprint={footprint} api={api} library={library} onChange={(models) => set({ models })} />
      </Section>
      {(d.packages?.length ?? 0) > 1 && (
        <div className="flex flex-wrap gap-2">
          {d.packages![0]!.id !== p.id && <Button onClick={() => change((x) => ({ ...x, definition: { ...x.definition, packages: [p, ...x.definition.packages!.filter((k) => k.id !== p.id)] } }))}>Make this the default</Button>}
          <Button look="quiet" onClick={() => change((x) => ({ ...x, definition: { ...x.definition, packages: x.definition.packages!.filter((k) => k.id !== p.id) } }))}>
            Delete this package
          </Button>
        </div>
      )}
      <Dialog title="Make a footprint" open={open === 'make'} onClose={() => setOpen(null)} drawer>
        <Maker
          pins={d.pins.length}
          onMake={(shape) => {
            fit({ id: `fp-${newId()}@1`, version: 1, name: p.name || 'Footprint', source: 'user', provenance: { basis: 'user', enteredAt: Date.now() }, ...shape });
            setOpen(null);
          }}
        />
      </Dialog>
      <ShapePicker kind="footprint" library={library} open={open === 'choose'} onClose={() => setOpen(null)} onPick={(shape) => fit(structuredClone(shape) as Footprint)} />
      <Dialog title="Match pins to pads" open={open === 'pads'} onClose={() => setOpen(null)} drawer>
        <div className="space-y-3">
          <p className="text-sm text-muted">Empty means the pad with the pin's own number. Give several pads with commas.</p>
          {d.pins.map((pin) => (
            <TextField
              key={pin.id}
              label={`Pin ${pin.number} ${pin.name}`}
              value={p.pads?.[pin.id]?.join(', ') ?? ''}
              validate={(v) => { const gone = split(v).filter((n) => !pads.has(n)); return gone.length ? `There is no pad ${gone.join(', ')}.` : null; }}
              onCommit={(v) => {
                const { [pin.id]: _old, ...rest } = p.pads ?? {};
                const next = { ...rest, ...(split(v).length && { [pin.id]: split(v) }) };
                set({ pads: Object.keys(next).length ? next : undefined });
              }}
            />
          ))}
        </div>
      </Dialog>
    </div>
  );
}
const split = (text: string) => text.split(',').map((s) => s.trim()).filter(Boolean);

/** Starting sizes are blank on purpose. A believable default would end up on a board unchecked. */
function Maker({ pins, onMake }: { pins: number; onMake: (shape: Pick<Footprint, 'pads' | 'graphics'>) => void }) {
  const [plan, setPlan] = useState<Partial<FootprintPlan>>({ layout: pins === 2 ? 'two_pad' : 'dual_row', mount: 'smd', count: pins || undefined });
  const [body, setBody] = useState<{ length?: number; width?: number }>({});
  const [exposed, setExposed] = useState<{ width?: number; height?: number }>({});
  const set = (next: Partial<FootprintPlan>) => setPlan({ ...plan, ...next });
  const { layout = 'dual_row', mount = 'smd' } = plan;
  const complete: FootprintPlan = {
    layout, mount, count: plan.count ?? 0, pitch: plan.pitch ?? 0, span: plan.span ?? 0, padLength: plan.padLength ?? 0, padWidth: plan.padWidth ?? 0,
    ...(mount === 'through_hole' && plan.drill && { drill: plan.drill }),
    ...(body.length && body.width && { body: { length: body.length, width: body.width } }),
    ...(exposed.width && exposed.height && { exposed: { width: exposed.width, height: exposed.height } }),
  };
  const problem = planProblem(complete);
  const shape = problem ? null : makeFootprint(complete);
  return (
    <div className="space-y-4">
      <p className="text-muted">Copy the sizes from the package drawing or land pattern in the datasheet.</p>
      <Select
        label="Layout"
        value={layout}
        onChange={(v) => set({ layout: v, ...(v === 'two_pad' && { count: 2 }) })}
        options={[
          { value: 'two_pad', label: 'Two pads, such as 0805' },
          { value: 'dual_row', label: 'Two rows, such as SOIC or DIP' },
          { value: 'quad', label: 'Four sides, such as QFP or QFN' },
          { value: 'single_row', label: 'One row, such as a header' },
        ]}
      />
      <Select label="Pads" value={mount} onChange={(v) => set({ mount: v })} options={[{ value: 'smd', label: 'Surface mount' }, { value: 'through_hole', label: 'Through the board' }]} />
      {layout !== 'two_pad' && <TextField label="Number of pins" value={plan.count ? String(plan.count) : ''} validate={(v) => (/^\d+$/.test(v.trim()) ? null : 'Enter a whole number.')} onCommit={(v) => set({ count: Number(v) })} />}
      <div className="grid grid-cols-2 gap-3">
        {layout !== 'two_pad' && <MmField label="Pitch" value={plan.pitch} positive onCommit={(pitch) => set({ pitch })} />}
        {layout !== 'single_row' && <MmField label={layout === 'two_pad' ? 'Pad centre to centre' : 'Row centre to centre'} value={plan.span} positive onCommit={(span) => set({ span })} />}
        <MmField label="Pad length, along the lead" value={plan.padLength} positive onCommit={(padLength) => set({ padLength })} />
        <MmField label="Pad width" value={plan.padWidth} positive onCommit={(padWidth) => set({ padWidth })} />
        {mount === 'through_hole' && <MmField label="Hole" value={plan.drill} positive onCommit={(drill) => set({ drill })} />}
        <MmField label="Body length (optional)" value={body.length} positive onCommit={(length) => setBody({ ...body, length })} onClear={() => setBody({ ...body, length: undefined })} />
        <MmField label="Body width (optional)" value={body.width} positive onCommit={(width) => setBody({ ...body, width })} onClear={() => setBody({ ...body, width: undefined })} />
        {layout !== 'two_pad' && layout !== 'single_row' && mount === 'smd' && (
          <>
            <MmField label="Exposed pad width (optional)" value={exposed.width} positive onCommit={(width) => setExposed({ ...exposed, width })} onClear={() => setExposed({ ...exposed, width: undefined })} />
            <MmField label="Exposed pad height" value={exposed.height} positive onCommit={(height) => setExposed({ ...exposed, height })} onClear={() => setExposed({ ...exposed, height: undefined })} />
          </>
        )}
      </div>
      {shape ? <FootprintDrawing footprint={{ id: 'preview', version: 1, name: 'preview', source: 'user', ...shape }} className="max-h-72 rounded-lg" /> : <p className="text-muted">{problem}</p>}
      <p className="text-sm text-muted">Pads are numbered anticlockwise from the top left. Check that against the drawing. The courtyard is 0.25 mm around everything.</p>
      <Button look="primary" disabled={!shape} onClick={() => shape && onMake(shape)}>
        Use this footprint
      </Button>
    </div>
  );
}

function PadsEditor({ footprint, onChange }: { footprint: Footprint; onChange: (pads: Pad[]) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(20);
  const { pads } = footprint;
  const pad = pads.find((p) => p.id === open);
  const set = (next: Partial<Pad>) => onChange(pads.map((p) => (p.id === open ? clean({ ...p, ...next }) : p)));
  const add = () => {
    const id = newId('pad');
    const last = pads.at(-1);
    onChange([...pads, last ? { ...last, id, number: String(pads.length + 1), position: { x: last.position.x + last.width * 2, y: last.position.y } } : { id, number: '1', shape: 'rect', mount: 'smd', position: { x: 0, y: 0 }, width: mm(1), height: mm(1), rotation: 0 }]);
    setOpen(id);
  };
  return (
    <div className="space-y-3">
      <ul className={`divide-y divide-line ${CARD}`}>
        {pads.slice(0, shown).map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => setOpen(p.id)} className="flex min-h-12 w-full items-center justify-between gap-3 px-4 text-left hover:bg-raised">
              <span className="font-semibold text-gold">{p.number || 'No number'}</span>
              <span className="text-right text-sm text-muted">
                {formatLength(p.width, 'mm')} × {formatLength(p.height, 'mm')} at {formatLength(p.position.x, 'mm')}, {formatLength(p.position.y, 'mm')}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button onClick={add}>Add a pad</Button>
        {pads.length > shown && <Button onClick={() => setShown(shown + 100)}>Show all {pads.length}</Button>}
      </div>
      <Dialog title={pad ? `Pad ${pad.number || 'without a number'}` : ''} open={pad !== undefined} onClose={() => setOpen(null)} drawer>
        {pad && (
          <div className="space-y-4">
            <TextField label="Number" value={pad.number} onCommit={(number) => set({ number: number.trim() })} />
            <Select label="Kind" value={pad.mount} onChange={(mount) => set(mount === 'smd' ? { mount, drill: undefined, drillHeight: undefined, drillOffset: undefined, plated: undefined } : { mount, side: undefined, drill: pad.drill ?? Math.round(Math.min(pad.width, pad.height) / 2) })} options={[{ value: 'smd', label: 'Surface mount' }, { value: 'through_hole', label: 'Through the board' }]} />
            <Select label="Shape" value={pad.shape} onChange={(shape) => set({ shape, cornerRatio: shape === 'roundrect' ? (pad.cornerRatio ?? 0.25) : undefined })} options={[{ value: 'rect', label: 'Rectangle' }, { value: 'roundrect', label: 'Rounded rectangle' }, { value: 'circle', label: 'Circle' }, { value: 'oval', label: 'Oval' }]} />
            <div className="grid grid-cols-2 gap-3">
              <MmField label="Centre X, right" value={pad.position.x} onCommit={(x) => set({ position: { ...pad.position, x } })} />
              <MmField label="Centre Y, down" value={pad.position.y} onCommit={(y) => set({ position: { ...pad.position, y } })} />
              <MmField label="Width" value={pad.width} positive onCommit={(width) => set({ width })} />
              <MmField label="Height" value={pad.height} positive onCommit={(height) => set({ height })} />
              {pad.mount === 'through_hole' && <MmField label="Hole" value={pad.drill} positive onCommit={(drill) => set({ drill })} />}
              {pad.mount === 'through_hole' && <MmField label="Slot height (optional)" value={pad.drillHeight} positive onCommit={(drillHeight) => set({ drillHeight })} onClear={() => set({ drillHeight: undefined })} />}
            </div>
            <TextField label="Turned anticlockwise" value={String(pad.rotation)} suffix="°" validate={(v) => (v.trim() && Number.isFinite(Number(v)) ? null : 'Enter degrees.')} onCommit={(v) => set({ rotation: Number(v) })} />
            {pad.shape === 'roundrect' && <TextField label="Corner radius" value={String(Math.round((pad.cornerRatio ?? 0.25) * 100))} suffix="%" validate={(v) => (Number(v) >= 0 && Number(v) <= 50 && v.trim() ? null : 'Enter 0 to 50.')} onCommit={(v) => set({ cornerRatio: Number(v) / 100 })} />}
            {pad.mount === 'through_hole' && <Check label="Plated with copper" checked={pad.plated !== false} onChange={(on) => set({ plated: on ? undefined : false })} />}
            {pad.mount === 'smd' && <Check label="On the opposite side" checked={pad.side === 'opposite'} onChange={(on) => set({ side: on ? 'opposite' : undefined })} />}
            <Check label="Open in the solder mask" checked={pad.mask !== false} onChange={(on) => set({ mask: on ? undefined : false })} />
            {pad.mount === 'smd' && <Check label="Gets solder paste" checked={pad.paste !== false} onChange={(on) => set({ paste: on ? undefined : false })} />}
            <MmField label="Its own solder mask margin (optional)" value={pad.maskMargin} onCommit={(maskMargin) => set({ maskMargin })} onClear={() => set({ maskMargin: undefined })} />
            <MmField label="Its own paste margin (optional)" value={pad.pasteMargin} onCommit={(pasteMargin) => set({ pasteMargin })} onClear={() => set({ pasteMargin: undefined })} />
            <div className="flex justify-between">
              <Button
                look="quiet"
                onClick={() => {
                  setOpen(null);
                  onChange(pads.filter((p) => p.id !== open));
                }}
              >
                Delete pad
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

const AXES = ['x', 'y', 'z'] as const;
const AXIS_WORDS = { x: 'X, right', y: 'Y, down', z: 'Z, up' } as const;

function Models({ pack, footprint, api, library, onChange }: { pack: PartPackage; footprint: Footprint | null; api: EngineeringApi; library: TabProps['library']; onChange: (models: PartModel[] | undefined) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const models = pack.models ?? [];
  const set = (id: string, next: Partial<PartModel>) => onChange(models.map((m) => (m.id === id ? { ...m, ...next } : m)));
  const number = (text: string) => (text.trim() && Number.isFinite(Number(text)) ? null : 'Enter a number.');

  const attach = async (file: File) => {
    setProblem(null);
    setNote(null);
    if (file.size > MAX_MODEL_BYTES) return setProblem(`The file is larger than ${MAX_MODEL_BYTES / 1024 / 1024} MB.`);
    setBusy(true);
    const added = await library.addModel(file.name, new Uint8Array(await file.arrayBuffer())).catch(() => null);
    setBusy(false);
    if (!added) return setProblem('The file could not be read.');
    if (!added.ok) return setProblem(added.error);
    const { sha256, name, info } = added.value;
    const zero = { x: 0, y: 0, z: 0 };
    onChange([...models, { id: newId('mdl'), name, format: info.format, sha256, offset: zero, rotation: zero, scale: { x: 1, y: 1, z: 1 }, accuracy: 'unknown', provenance: { basis: 'user', enteredAt: Date.now() } }]);
    setNote(info.noPreview ?? describeSize(info.size!, footprint));
  };
  return (
    <div className="space-y-4">
      {models.map((m) => (
        <div key={m.id} className={`space-y-4 p-4 ${CARD}`}>
          <h3 className="font-semibold">{m.name}</h3>
          <ModelView api={api} model={m} footprint={footprint} />
          <details>
            <summary className="flex min-h-11 items-center">Position, turn and size</summary>
            <div className="space-y-3 pb-2">
              <div className="grid grid-cols-3 gap-2">{AXES.map((axis) => <MmField key={axis} label={AXIS_WORDS[axis]} value={m.offset[axis]} onCommit={(v) => set(m.id, { offset: { ...m.offset, [axis]: v } })} />)}</div>
              <div className="grid grid-cols-3 gap-2">{AXES.map((axis) => <TextField key={axis} label={`Turn about ${axis.toUpperCase()}`} suffix="°" value={String(m.rotation[axis])} validate={number} onCommit={(v) => set(m.id, { rotation: { ...m.rotation, [axis]: Number(v) } })} />)}</div>
              <div className="grid grid-cols-3 gap-2">{AXES.map((axis) => <TextField key={axis} label={`Scale ${axis.toUpperCase()}`} value={String(m.scale[axis])} validate={(v) => (Number(v) > 0 ? number(v) : 'Enter a number above zero.')} onCommit={(v) => set(m.id, { scale: { ...m.scale, [axis]: Number(v) } })} />)}</div>
            </div>
          </details>
          <Select label="Accuracy" value={m.accuracy} onChange={(accuracy) => set(m.id, { accuracy })} options={[{ value: 'unknown', label: 'Unknown' }, { value: 'approximate', label: 'Approximate' }, { value: 'exact', label: 'Exact dimensions' }]} />
          <SourceFields value={m.provenance} onChange={(provenance) => set(m.id, { provenance })} />
          <Button look="quiet" onClick={() => onChange(models.length > 1 ? models.filter((x) => x.id !== m.id) : undefined)}>
            Remove model
          </Button>
        </div>
      ))}
      <input
        ref={picker}
        type="file"
        className="sr-only"
        aria-label="3D model file"
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void attach(file);
        }}
      />
      <Button disabled={busy} onClick={() => picker.current?.click()}>
        {busy ? 'Checking the file…' : 'Attach a GLB, GLTF or STEP file'}
      </Button>
      <Problem>{problem}</Problem>
      {note && <p role="status">{note}</p>}
      <p className="text-sm text-muted">Up to {MAX_MODEL_BYTES / 1024 / 1024} MB. GLB is the best choice: it can be shown here and needs no other files.</p>
    </div>
  );
}

/** Files saved in the wrong unit are the usual surprise, so the size is said out loud. */
function describeSize(size: { x: number; y: number; z: number }, footprint: Footprint | null): string {
  const text = `The model is ${[size.x, size.y, size.z].map((v) => Number(v.toPrecision(3))).join(' × ')} mm.`;
  const reach = footprint ? (2 * Math.max(...footprint.pads.map((p) => Math.max(Math.abs(p.position.x) + p.width / 2, Math.abs(p.position.y) + p.height / 2)))) / 1e6 : 0;
  const ratio = reach ? Math.max(size.x, size.y) / reach : 1;
  return ratio > 8 || ratio < 0.12 ? `${text} That does not fit this footprint. It may be in another unit, so check the scale.` : text;
}
