import { packageOf } from '@/shared/components/packages';
import type { Pin } from '@/shared/components/model';
import type { Point } from '@/shared/core/geometry';
import type { WireTarget } from '@/shared/engineering/schematicCommands';
import { routeHref } from '@/shared/navigation/routes';
import type { ProjectDocument } from '@/shared/project/model';
import { pinSpots, sheetIndex } from '@/shared/schematic/geometry';
import { nodeOf, pinKey, endsOf } from '@/shared/schematic/graph';
import type { SchematicSheet } from '@/shared/schematic/model';
import { Button, Section, Select, TextField } from '@/shared/ui/controls';
import { Toggle } from '@/shared/ui/fields';
import type { RunCommand } from '@/shared/ui/runner';
import { kindOf } from './sheetItems';

const TYPE_WORDS: Record<Pin['type'], string> = { input: 'Input', output: 'Output', bidirectional: 'Input or output', power_in: 'Power input', power_out: 'Power output', passive: 'Passive', open_collector: 'Open collector', open_emitter: 'Open emitter', tri_state: 'Three-state output', open_drain: 'Open drain', free: 'Free to use', unspecified: 'Type not stated', no_connect: 'Do not connect' };

interface Props {
  project: ProjectDocument;
  sheet: SchematicSheet;
  selected: readonly string[];
  run: RunCommand;
  onErase: (ids: string[]) => void;
  onOpenSheet: (sheetId: string) => void;
  onNet: (netId: string) => void;
  onWireFrom: (end: WireTarget, at: Point) => void;
}

/** Everything about what is selected, editable without touching the drawing. */
export function Inspector(props: Props) {
  const { project, sheet, selected, onErase, onOpenSheet, onNet } = props;
  const [id] = selected;
  if (!id) return <p className="text-muted">Tap a part, wire or label on the sheet, or choose a part under Parts.</p>;
  if (selected.length > 1) return <p className="text-muted">{selected.length} things are selected. Drag any of them to move them together.</p>;
  const kind = kindOf(project, sheet, id);
  if (kind === 'symbol') return <PartDetails {...props} symbolId={id} />;
  if (kind === 'block') {
    const inner = project.schematic.sheets.find((s) => s.id === id)!;
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold">Sheet {inner.name}</h2>
        <p className="text-muted">
          {inner.symbols.length} symbols, {inner.labels.filter((l) => l.scope === 'sheet').length} connections to this sheet. To add one, open the sheet and place a label there that also shows on its block.
        </p>
        <Button look="primary" onClick={() => onOpenSheet(id)}>
          Open sheet
        </Button>
      </div>
    );
  }
  if (kind === 'bus') return <p className="text-muted">A bus line from the imported drawing. The nets in it were worked out on import. This line only shows where they ran.</p>;
  const netId = [...sheet.wires, ...sheet.labels, ...(sheet.powers ?? []), ...(sheet.junctions ?? [])].find((i) => i.id === id)?.netId;
  const net = project.connectivity.nets.find((n) => n.id === netId);
  const words = { wire: 'Wire', label: 'Net label', power: 'Power sign', junction: 'Junction' } as const;
  return (
    <div className="space-y-3">
      <h2 className="text-xl font-semibold">
        {words[kind as keyof typeof words]} <span className="font-normal text-muted">on net {net?.name}</span>
      </h2>
      <p className="text-muted">{net ? pinsOf(project, net.pins) || 'No pins are on this net yet.' : ''}</p>
      <div className="flex flex-wrap gap-2">
        {net && <Button onClick={() => onNet(net.id)}>Open net {net.name}</Button>}
        <Button onClick={() => onErase([id])}>Delete {words[kind as keyof typeof words].toLowerCase()}</Button>
      </div>
      {kind === 'wire' && <p className="text-sm text-muted">Deleting a wire parts whatever it alone held together.</p>}
    </div>
  );
}

const pinsOf = (project: ProjectDocument, pins: readonly { componentId: string; pinId: string }[]) => {
  const index = sheetIndex(project);
  return pins.map((p) => `${index.component(p.componentId)?.reference ?? '?'} pin ${index.definition(p.componentId)?.pins.find((x) => x.id === p.pinId)?.number ?? '?'}`).join(', ');
};

function PartDetails({ project, sheet, symbolId, run, onErase, onNet, onWireFrom }: Props & { symbolId: string }) {
  const index = sheetIndex(project);
  const placed = sheet.symbols.find((s) => s.id === symbolId)!;
  const component = index.component(placed.componentId);
  const definition = index.definition(placed.componentId);
  const shape = index.shape(placed.componentId);
  if (!component || !definition || !shape) return <p className="text-muted">That part is no longer in the project.</p>;
  const chosen = packageOf(definition, component.packageId);
  const packages = definition.packages ?? [];
  const spots = new Map(pinSpots(placed, shape).map((p) => [p.pinId, p.position]));
  const wired = new Set(project.schematic.sheets.flatMap((s) => s.wires.flatMap((w) => endsOf(w).flatMap((e) => nodeOf(s, e) ?? []))));
  const others = project.components.filter((c) => c.id !== component.id).map((c) => c.reference);
  const [here, elsewhere] = [definition.pins.filter((p) => spots.has(p.id)), definition.pins.filter((p) => !spots.has(p.id))];
  return (
    <div className="space-y-2">
      <h2 className="text-xl font-semibold">
        {component.reference}
        <span className="ml-2 font-normal text-muted">{definition.name}</span>
      </h2>
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Reference"
          value={component.reference}
          validate={(text) => (!text.trim() ? 'A part needs a reference.' : others.includes(text.trim()) ? `${text.trim()} is already in use.` : null)}
          onCommit={(reference) => run({ type: 'component.update', componentId: component.id, reference })}
        />
        <TextField label="Value" value={component.value} onCommit={(value) => run({ type: 'component.update', componentId: component.id, value })} />
      </div>
      {packages.length > 1 ? (
        <Select label="Footprint" value={chosen?.id ?? ''} options={packages.map((p) => ({ value: p.id, label: p.name }))} onChange={(packageId) => run({ type: 'component.update', componentId: component.id, packageId })} />
      ) : (
        <p className="flex min-h-11 flex-wrap items-center gap-x-2">
          <span className="text-muted">Footprint</span> {chosen?.name ?? (definition.footprintRef ? project.shapes.footprints.find((x) => x.id === definition.footprintRef)?.name : undefined) ?? 'None'}
          <a href={routeHref({ page: 'studio', studio: 'library', projectId: project.id, item: `part-${definition.id}` })} className="flex min-h-11 items-center underline underline-offset-4">
            Open in Library
          </a>
        </p>
      )}
      <Toggle label="Do not fit this part" checked={component.doNotPopulate} onChange={(doNotPopulate) => run({ type: 'component.update', componentId: component.id, doNotPopulate })} />
      <Toggle label="Not for the board" checked={component.offBoard === true} onChange={(offBoard) => run({ type: 'component.update', componentId: component.id, offBoard })} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => run({ type: 'symbol.remove', sheetId: sheet.id, symbolId })}>Take off drawing</Button>
        <Button onClick={() => onErase([symbolId])}>Delete part</Button>
      </div>

      <Section title="Pins">
        <ul className="divide-y divide-line">
          {[...here, ...elsewhere].map((pin) => {
            const net = project.connectivity.nets.find((n) => n.pins.some((p) => p.componentId === component.id && p.pinId === pin.id));
            const at = spots.get(pin.id);
            const mark = sheet.noConnects?.find((m) => m.symbolId === symbolId && m.pinId === pin.id);
            const state = net ? (wired.has(pinKey(component.id, pin.id)) ? null : 'no wire drawn') : mark ? 'marked no connect' : pin.type === 'no_connect' ? null : pin.required ? 'must be connected' : 'open';
            return (
              <li key={pin.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3">
                  <span className="min-w-0">
                    <span className="inline-block min-w-8 text-muted">{pin.number}</span> {pin.name || '(no name)'}
                    <span className="block text-sm text-muted">
                      {[TYPE_WORDS[pin.type] ?? pin.type, pin.role, pin.voltageRange && `${pin.voltageRange.min} to ${pin.voltageRange.max} V`, !at && 'on another section'].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    {net && (
                      <Button look="quiet" label={`Net ${net.name}, on pin ${pin.number}`} onClick={() => onNet(net.id)}>
                        {net.name}
                      </Button>
                    )}
                    {at && pin.type !== 'no_connect' && !mark && (
                      <Button label={`Wire from pin ${pin.number}`} onClick={() => onWireFrom({ kind: 'pin', id: symbolId, pinId: pin.id }, at)}>
                        Wire
                      </Button>
                    )}
                    {net && (
                      <Button look="quiet" label={`Disconnect pin ${pin.number}`} onClick={() => run({ type: 'pin.disconnect', pin: { componentId: component.id, pinId: pin.id } })}>
                        Disconnect
                      </Button>
                    )}
                  </span>
                </div>
                {state && <p className={`text-sm ${state === 'must be connected' ? 'text-warn' : 'text-muted'}`}>{state[0]!.toUpperCase() + state.slice(1)}</p>}
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}
