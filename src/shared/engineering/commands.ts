import type { ComponentDefinition, ComponentInstance } from '../components/model';
import { embedDefinition, embedVersioned, isLibraryRef, type PinMap } from '../components/ownership';
import { footprintRefOf, packageOf } from '../components/packages';
import { assessConnection, findPin, type ConnectionDecision, type ConnectionDiagnostic } from '../connectivity/connection';
import type { ElectricalDomain, Net, PinRef, VoltageRange } from '../connectivity/model';
import type { MergeDiagnostic, MergeResolution } from '../connectivity/netMerge';
import { connectPin, findNetOfPin } from '../connectivity/operations';
import type { Point } from '../core/geometry';
import { formatLength, mm } from '../core/units';
import type { ManufacturingJob } from '../manufacturing/model';
import type { MountingHole } from '../mechanical/model';
import { boardSync, compareBoard } from '../pcb/annotation';
import { outlineProblem, stackupThickness } from '../pcb/board';
import { findRoom, roomOf, waitingParts } from '../pcb/place';
import type { DesignRule } from '../pcb/designRules';
import { type Appearance, type CopperLayerCount, type Corners, COPPER_LAYER_COUNTS, countCopperLayers, DEFAULT_APPEARANCE, type Placement, setCopperLayerCount, type Stackup } from '../pcb/model';
import { mergeProjectNets, updateProjectDefinition } from '../project/commands';
import type { DesignSlice, ProjectDocument } from '../project/model';
import type { Transaction } from '../project/transaction';
import type { Footprint, SymbolShape } from '../shapes/model';
import { drawSymbol, eraseComponent, freePin, redrawDefinition, SCHEMATIC_COMMANDS, type SchematicPayloads, type SymbolSpot } from './schematicCommands';
import { type Fault, faultProblem } from '../simulation/fault';
import { markedOpen } from '../schematic/graph';
import { FAB_PROFILES, type FabProfile } from '../pcb/profiles';
import { validateProject } from '../validation/engine';
import type { SeverityChoice } from '../validation/guardrails';
import { isLocked } from '../validation/model';
import { CORE_RULES } from '../validation/rules';

/** What each command needs. A command's `type` picks its payload, so a mismatch does not compile. */
export interface CommandPayloads extends SchematicPayloads {
  /** Copies the definition into the project if needed. Without `reference`, the next free one is used. `place` also puts it on the board, and `draw` on a sheet. */
  'component.add': PartBundle & { reference?: string; value?: string; parameters?: Record<string, string>; packageId?: string; place?: Spot; draw?: SymbolSpot };
  'component.update': { componentId: string } & Partial<Pick<ComponentInstance, 'reference' | 'value' | 'parameters' | 'doNotPopulate' | 'offBoard' | 'packageId'>>;
  /** Also removes its symbols, footprint, connections and firmware pin mappings. */
  'component.remove': { componentId: string };
  /** Moves the project to another published version of a part. */
  'definition.update': PartBundle & { pinMap?: PinMap };
  /** Puts a part in the project's own list, ready to place. */
  'definition.add': PartBundle;
  /** Refused while a placed part uses it. */
  'definition.remove': { definitionId: string };
  'net.create': { name: string } & Partial<NetSettings>;
  /** `null` clears a setting back to "not stated". */
  'net.update': { netId: string; name?: string } & NetChanges;
  /** Refused while wires, tracks or anything else still use the net. */
  'net.remove': { netId: string };
  'net.merge': { intoId: string; fromId: string; resolution?: MergeResolution };
  'pin.connect': { netId: string; pin: PinRef; approve?: ConnectionDecision[] };
  'pin.disconnect': { pin: PinRef };
  'domain.create': { name: string; isolated: boolean } & Partial<Pick<ElectricalDomain, 'nominalVoltage' | 'voltageRange'>>;
  /** `null` clears a voltage back to "not stated". */
  'domain.update': { domainId: string; name?: string; isolated?: boolean; nominalVoltage?: number | null; voltageRange?: VoltageRange | null };
  /** Its nets stay, with no domain stated. */
  'domain.remove': { domainId: string };
  'footprint.add': { footprint: Footprint };
  'symbol.add': { symbol: SymbolShape };
  /** Puts a part that is already in the project on the board. */
  'placement.add': { componentId: string } & Spot;
  /** A locked part only moves in the same command that unlocks it. */
  'placement.update': { placementId: string } & Partial<Pick<Placement, 'position' | 'rotation' | 'side' | 'locked'>>;
  /** Takes the part off the board. The part and its connections stay in the project. */
  'placement.remove': { placementId: string };
  /**
   * Brings the board up to date with the schematic: places the parts named, takes off the
   * copper named, and notes what the person has now seen. Every conflict must be accepted by id.
   */
  'board.sync': { place: string[]; removeCopper?: string[]; accept: string[] };
  /** `null` clears a setting back to "not stated". A stated stackup sets the board's thickness. */
  'board.update': { outline?: Point[]; corners?: Corners | null; thickness?: number; copperLayers?: CopperLayerCount; stackup?: Stackup | null; appearance?: Partial<Appearance> };
  'mounting_hole.add': Pick<MountingHole, 'position' | 'diameter'>;
  'mounting_hole.update': { holeId: string } & Partial<Pick<MountingHole, 'position' | 'diameter'>>;
  'mounting_hole.remove': { holeId: string };
  'design_rule.create': Pick<DesignRule, 'name' | 'kind' | 'minimum' | 'scope' | 'targetId'>;
  'design_rule.update': { ruleId: string } & Partial<Pick<DesignRule, 'name' | 'minimum' | 'enabled'>>;
  'design_rule.remove': { ruleId: string };
  /** `null` goes back to no profile. A named one is copied from the app, so its figures cannot be mistyped. */
  'guardrails.profile': { profile: Exclude<FabProfile['id'], 'custom'> | Pick<FabProfile, 'name' | 'limits'> | null };
  /** `null` goes back to the rule's own severity. Refused for a locked rule. */
  'guardrails.severity': { ruleId: string; severity: SeverityChoice | null };
  'fault.create': Pick<Fault, 'name' | 'kind'> & Partial<Pick<Fault, 'pin' | 'netIds' | 'componentId' | 'parameters'>>;
  'fault.remove': { faultId: string };
  /** Records an intended run. Its status is `blocked` if checks find errors. */
  'manufacturing_job.create': Pick<ManufacturingJob, 'name' | 'outputs' | 'boardQuantity' | 'finish'> & { notes?: string };
}
/** Where a part goes on the board. Without a rotation or side: not turned, on the front. */
export type Spot = Pick<Placement, 'position'> & Partial<Pick<Placement, 'rotation' | 'side'>>;
/** A part with the symbols and footprints it names. The library's `bundle` returns exactly this. */
export interface PartBundle {
  definition: ComponentDefinition;
  symbols?: SymbolShape[];
  footprints?: Footprint[];
}
type NetSettings = Required<Pick<Net, 'kind' | 'netClassId' | 'nominalVoltage' | 'voltageRange' | 'maxCurrent' | 'domainId'>>;
type NetChanges = Partial<Pick<NetSettings, 'kind' | 'netClassId'>> & {
  [K in 'nominalVoltage' | 'voltageRange' | 'maxCurrent' | 'domainId']?: NetSettings[K] | null;
};

export type CommandType = keyof CommandPayloads;
export type EngineeringCommand = { [T in CommandType]: { type: T } & CommandPayloads[T] }[CommandType];
export type CommandDiagnostic = ConnectionDiagnostic | MergeDiagnostic;

/** Filled in while a command runs. */
export interface CommandReport {
  /** What was changed, by name, for the revision log. */
  detail: string | null;
  /** Id of the object made, for `create` and `add` commands. */
  createdId: string | null;
  /** Things the person should know although the command worked. */
  notices: string[];
  /** Structured reasons, for merges and connections. Present whether or not the command worked. */
  diagnostics: CommandDiagnostic[];
}

export interface CommandContext {
  now(): number;
  newId(prefix: string): string;
}

interface Handler<T extends CommandType> {
  label: string;
  /** The slice whose owner may run this. The command may still repair references elsewhere. */
  authority: DesignSlice;
  run(tx: Transaction, payload: CommandPayloads[T], report: CommandReport, context: CommandContext): void;
}

const findNet = (tx: Transaction, id: string): Net => tx.project.connectivity.nets.find((n) => n.id === id) ?? tx.abort('That net does not exist.');
const findComponent = (tx: Transaction, id: string): ComponentInstance =>
  tx.project.components.find((c) => c.id === id) ?? tx.abort('That part does not exist.');

function cleanName(tx: Transaction, what: string, name: string, taken: readonly string[]): string {
  const clean = name.trim();
  if (!clean) return tx.abort(`${what} needs a name.`);
  if (taken.includes(clean)) return tx.abort(`${clean} is already in use.`);
  return clean;
}

export function nextReference(components: readonly ComponentInstance[], prefix: string): string {
  const taken = new Set(components.map((c) => c.reference));
  let number = 1;
  while (taken.has(`${prefix}${number}`)) number++;
  return `${prefix}${number}`;
}

/** Copies a part and its shapes in together, or keeps the project's own version of the part. */
function embedPart(tx: Transaction, { definition, symbols = [], footprints = [] }: PartBundle, report: CommandReport): void {
  const embedded = embedDefinition(tx.project.definitions, definition);
  if (!embedded.ok) return tx.abort(embedded.error);
  if (embedded.value.keptVersion !== null) {
    // The shapes offered belong to the version that was not used.
    report.notices.push(`This project keeps version ${embedded.value.keptVersion} of ${definition.name}. Update the part to use version ${definition.version}.`);
    return;
  }
  embedShapes(tx, definition, symbols, footprints);
  tx.update('definitions', () => embedded.value.definitions);
}

/** Library shapes have a new id for each version, so adding one never changes a shape another part uses. */
function embedShapes(tx: Transaction, definition: ComponentDefinition, symbols: SymbolShape[], footprints: Footprint[]): void {
  const add = <T extends SymbolShape | Footprint>(owned: T[], offered: T[]): T[] =>
    offered.reduce((list, shape) => {
      const next = embedVersioned(list, shape);
      return next.ok ? next.value.items : tx.abort(next.error);
    }, owned);
  const shapes = { symbols: add(tx.project.shapes.symbols, symbols), footprints: add(tx.project.shapes.footprints, footprints) };
  const missing = [
    ...(definition.symbols ?? []).filter((s) => isLibraryRef(s.ref) && !shapes.symbols.some((x) => x.id === s.ref)).map((s) => `symbol "${s.name}"`),
    ...(definition.packages ?? []).filter((p) => isLibraryRef(p.footprintRef) && !shapes.footprints.some((x) => x.id === p.footprintRef)).map((p) => `footprint for "${p.name}"`),
  ];
  if (missing.length) return tx.abort(`${definition.name} came without its ${missing.join(' and ')}.`);
  if (shapes.symbols !== tx.project.shapes.symbols || shapes.footprints !== tx.project.shapes.footprints) tx.update('shapes', () => shapes);
}

const length = (nm: number) => formatLength(nm, 'mm');
const spotName = ({ x, y }: Point) => `${length(x).replace(' mm', '')}, ${length(y)}`;
/** Any turn, as a figure from 0 up to 360. */
const wholeTurn = (degrees: number) => ((degrees % 360) + 360) % 360;

function putOnBoard(tx: Transaction, componentId: string, { position, rotation = 0, side = 'front' }: Spot, newId: CommandContext['newId']): string {
  const component = findComponent(tx, componentId);
  const { definitions, shapes, pcb } = tx.project;
  if (pcb.footprints.some((f) => f.componentId === componentId)) return tx.abort(`${component.reference} is already on the board.`);
  if (component.offBoard) return tx.abort(`${component.reference} is marked as not for the board.`);
  const definition = definitions.find((d) => d.id === component.definitionId);
  const ref = definition && footprintRefOf(definition, component);
  if (!shapes.footprints.some((f) => f.id === ref)) return tx.abort(`${component.reference} has no footprint, so it cannot go on the board yet.`);
  const id = newId('plc');
  tx.update('pcb', (p) => ({ ...p, footprints: [...p.footprints, { id, componentId, position, rotation: wholeTurn(rotation), side, locked: false }] }));
  return id;
}

const findPlacement = (tx: Transaction, id: string) => {
  const placement = tx.project.pcb.footprints.find((f) => f.id === id) ?? tx.abort('That part is not on the board.');
  return { placement, reference: tx.project.components.find((c) => c.id === placement.componentId)?.reference ?? 'Part' };
};
const findHole = (tx: Transaction, id: string) => tx.project.mechanical.mountingHoles.find((h) => h.id === id) ?? tx.abort('That mounting hole does not exist.');
function checkHole(tx: Transaction, diameter: number): void {
  if (!(diameter >= mm(0.5) && diameter <= mm(20))) return tx.abort('A mounting hole can be 0.5 to 20 mm across.');
}

/** Where a net is still used, in plain words. */
function usesOfNet(doc: ProjectDocument, netId: string): string[] {
  const uses = (items: readonly { netId: string }[]) => items.filter((item) => item.netId === netId).length;
  const counts: [string, number][] = [
    ['schematic wires', doc.schematic.sheets.reduce((n, s) => n + uses(s.wires), 0)],
    ['schematic labels', doc.schematic.sheets.reduce((n, s) => n + uses(s.labels), 0)],
    ['power signs', doc.schematic.sheets.reduce((n, s) => n + uses(s.powers ?? []), 0)],
    ['junctions', doc.schematic.sheets.reduce((n, s) => n + uses(s.junctions ?? []), 0)],
    ['tracks', uses(doc.pcb.tracks)],
    ['vias', uses(doc.pcb.vias)],
    ['zones', uses(doc.pcb.zones)],
    ['probes', doc.simulation.setups.reduce((n, s) => n + uses(s.probes), 0)],
    ['test faults', doc.faults.filter((f) => f.netIds.includes(netId)).length],
    ['design rules', doc.designRules.filter((r) => r.scope === 'net' && r.targetId === netId).length],
    ['differential pairs', doc.connectivity.differentialPairs.filter((p) => p.positiveNetId === netId || p.negativeNetId === netId).length],
  ];
  return counts.filter(([, n]) => n > 0).map(([what, n]) => `${what}: ${n}`);
}

export const COMMANDS: { readonly [T in CommandType]: Handler<T> } = {
  ...SCHEMATIC_COMMANDS,
  'component.add': {
    label: 'Add part',
    authority: 'components',
    run(tx, { reference, value = '', parameters = {}, packageId, place, draw, ...bundle }, report, { newId }) {
      const { definition } = bundle;
      embedPart(tx, bundle, report);
      const owned = tx.project.definitions.find((d) => d.id === definition.id)!;
      if (packageId !== undefined && !packageOf(owned, packageId)) return tx.abort(`${owned.name} version ${owned.version} has no such package.`);
      const { components } = tx.project;
      const name =
        reference === undefined
          ? nextReference(components, definition.referencePrefix)
          : cleanName(tx, 'A part', reference, components.map((c) => c.reference));
      const id = newId('cmp');
      tx.update('components', (list) => [
        ...list,
        { id, definitionId: definition.id, reference: name, value, parameters, doNotPopulate: false, ...(packageId !== undefined && { packageId }) },
      ]);
      report.createdId = id;
      if (place) putOnBoard(tx, id, place, newId);
      if (draw) drawSymbol(tx, id, draw, newId);
      report.detail = [name, value, definition.name, place && `at ${spotName(place.position)}`].filter(Boolean).join(', ');
    },
  },
  'component.update': {
    label: 'Edit part',
    authority: 'components',
    run(tx, { componentId, reference, value, parameters, doNotPopulate, offBoard, packageId }, report) {
      const current = findComponent(tx, componentId);
      if (offBoard && tx.project.pcb.footprints.some((f) => f.componentId === componentId)) return tx.abort(`${current.reference} is on the board. Take it off there first.`);
      const others = tx.project.components.filter((c) => c.id !== componentId).map((c) => c.reference);
      const next: ComponentInstance = {
        ...current,
        ...(reference !== undefined && { reference: cleanName(tx, 'A part', reference, others) }),
        ...(value !== undefined && { value }),
        ...(parameters !== undefined && { parameters }),
        ...(doNotPopulate !== undefined && { doNotPopulate }),
        ...(packageId !== undefined && { packageId }),
      };
      if (offBoard) next.offBoard = true;
      else if (offBoard === false) delete next.offBoard;
      const definition = tx.project.definitions.find((d) => d.id === current.definitionId);
      if (packageId !== undefined && definition && !packageOf(definition, packageId)) return tx.abort(`${definition.name} has no such package.`);
      tx.update('components', (list) => list.map((c) => (c.id === componentId ? next : c)));
      report.detail = [
        current.reference,
        next.reference !== current.reference && `renamed to ${next.reference}`,
        next.value !== current.value && `value ${next.value || 'cleared'}`,
        parameters !== undefined && 'parameters changed',
        packageId !== undefined && definition && `package ${packageOf(definition, packageId)?.name}`,
        next.doNotPopulate !== current.doNotPopulate && (next.doNotPopulate ? 'marked do not fit' : 'marked to fit'),
        next.offBoard !== current.offBoard && (next.offBoard ? 'marked as not for the board' : 'marked as for the board'),
      ]
        .filter(Boolean)
        .join(', ');
    },
  },
  'component.remove': {
    label: 'Delete part',
    authority: 'components',
    run(tx, { componentId }, report, { newId }) {
      const { reference } = findComponent(tx, componentId);
      report.detail = reference;
      const target = tx.project.firmware.targets.find((t) => t.componentId === componentId);
      if (target) return tx.abort(`${reference} runs the firmware "${target.name}". Remove or move that firmware first.`);
      const faults = tx.project.faults.filter((f) => f.componentId === componentId || f.pin?.componentId === componentId);
      if (faults.length) {
        report.notices.push(`Also deleted test faults on ${reference}: ${faults.map((f) => f.name).join(', ')}.`);
        tx.update('faults', (list) => list.filter((f) => !faults.includes(f)));
      }
      const mapped = tx.project.firmware.pinMappings.filter((m) => m.pin.componentId === componentId);
      if (mapped.length) {
        report.notices.push(`Also removed firmware pin names: ${mapped.map((m) => m.signal).join(', ')}.`);
        tx.update('firmware', (f) => ({ ...f, pinMappings: f.pinMappings.filter((m) => m.pin.componentId !== componentId) }));
      }
      const nets = new Set(tx.project.connectivity.nets.filter((n) => n.pins.some((p) => p.componentId === componentId)).map((n) => n.id));
      const routed = [...tx.project.pcb.tracks, ...tx.project.pcb.vias].some((t) => nets.has(t.netId));
      eraseComponent(tx, componentId, report, newId);
      if (routed && tx.project.pcb.footprints.some((x) => x.componentId === componentId)) report.notices.push(`${reference} also came off the board. Any tracks to it are still there.`);
      tx.update('pcb', (p) => ({ ...p, footprints: p.footprints.filter((x) => x.componentId !== componentId) }));
      tx.update('components', (list) => list.filter((c) => c.id !== componentId));
    },
  },
  'definition.update': {
    label: 'Update part version',
    authority: 'definitions',
    run(tx, { definition, symbols = [], footprints = [], pinMap }, report) {
      const from = tx.project.definitions.find((d) => d.id === definition.id)?.version;
      updateProjectDefinition(definition, pinMap).run(tx);
      embedShapes(tx, definition, symbols, footprints);
      redrawDefinition(tx, definition.id, (pinId) => (pinMap && Object.hasOwn(pinMap, pinId) ? pinMap[pinId]! : pinId));
      report.detail = `${definition.name}, version ${from} to ${definition.version}`;
    },
  },
  'definition.add': {
    label: 'Add part to project',
    authority: 'definitions',
    run(tx, bundle, report) {
      embedPart(tx, bundle, report);
      report.createdId = bundle.definition.id;
      report.detail = `${bundle.definition.name}, version ${tx.project.definitions.find((d) => d.id === bundle.definition.id)!.version}`;
    },
  },
  'definition.remove': {
    label: 'Remove part from project',
    authority: 'definitions',
    run(tx, { definitionId }, report) {
      const definition = tx.project.definitions.find((d) => d.id === definitionId) ?? tx.abort('This project does not have that part.');
      const placed = tx.project.components.filter((c) => c.definitionId === definitionId).map((c) => c.reference);
      if (placed.length) return tx.abort(`${definition.name} is placed as ${placed.join(', ')}. Delete those first.`);
      tx.update('definitions', (list) => list.filter((d) => d.id !== definitionId));
      report.detail = definition.name;
    },
  },
  'net.create': {
    label: 'Add net',
    authority: 'connectivity',
    run(tx, { name, ...settings }, report, { newId }) {
      const clean = cleanName(tx, 'A net', name, tx.project.connectivity.nets.map((n) => n.name));
      const netClassId = settings.netClassId ?? tx.project.connectivity.netClasses[0]?.id ?? tx.abort('This project has no net class.');
      const id = newId('net');
      tx.update('connectivity', (c) => ({
        ...c,
        nets: [...c.nets, { kind: 'unspecified', ...settings, id, name: clean, netClassId, pins: [] }],
      }));
      report.createdId = id;
      report.detail = clean;
    },
  },
  'net.update': {
    label: 'Edit net',
    authority: 'connectivity',
    run(tx, { netId, name, ...changes }, report) {
      const current = findNet(tx, netId);
      const others = tx.project.connectivity.nets.filter((n) => n.id !== netId).map((n) => n.name);
      const next: Record<string, unknown> = { ...current };
      if (name !== undefined) {
        next.name = cleanName(tx, 'A net', name, others);
        delete next.autoNamed;
      }
      if (changes.maxCurrent != null && !(changes.maxCurrent >= 0)) return tx.abort('A current is entered without a sign.');
      for (const key of ['kind', 'netClassId', 'nominalVoltage', 'voltageRange', 'maxCurrent', 'domainId'] as const) {
        if (changes[key] === null) delete next[key];
        else if (changes[key] !== undefined) next[key] = changes[key];
      }
      tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => (n.id === netId ? (next as Net) : n)) }));
      const words = { kind: 'kind', netClassId: 'net class', nominalVoltage: 'voltage', voltageRange: 'voltage limits', maxCurrent: 'expected current', domainId: 'domain' };
      const edited = Object.entries(words).filter(([key]) => key in changes && changes[key as keyof typeof changes] !== undefined);
      report.detail = [current.name, name !== undefined && next.name !== current.name && `renamed to ${next.name}`, ...edited.map(([, word]) => `${word} changed`)]
        .filter(Boolean)
        .join(', ');
    },
  },
  'net.remove': {
    label: 'Delete net',
    authority: 'connectivity',
    run(tx, { netId }, report) {
      const net = findNet(tx, netId);
      report.detail = net.name;
      const uses = usesOfNet(tx.project, netId);
      if (uses.length) return tx.abort(`${net.name} is still in use. Delete or move what uses it first.`, uses);
      if (net.pins.length) report.notices.push(`${net.pins.length} pins are now unconnected.`);
      tx.update('connectivity', (c) => ({ ...c, nets: c.nets.filter((n) => n.id !== netId) }));
    },
  },
  'net.merge': {
    label: 'Merge nets',
    authority: 'connectivity',
    run(tx, { intoId, fromId, resolution }, report) {
      const name = (id: string) => tx.project.connectivity.nets.find((n) => n.id === id)?.name ?? 'unknown net';
      report.detail = `${name(fromId)} into ${name(intoId)}`;
      mergeProjectNets(intoId, fromId, resolution, (found) => {
        report.diagnostics.push(...found);
        report.notices.push(...found.filter((d) => d.level === 'notice').map((d) => d.message));
      }).run(tx);
    },
  },
  'pin.connect': {
    label: 'Connect pin',
    authority: 'connectivity',
    run(tx, { netId, pin, approve }, report, { newId }) {
      const problems = assessConnection(tx.project, netId, pin, approve);
      report.diagnostics.push(...problems);
      if (problems.length) return tx.abort(problems.map((p) => p.message).join(' '));
      report.detail = `${findPin(tx.project, pin)?.label} to ${findNet(tx, netId).name}`;
      if (findNet(tx, netId).pins.some((p) => p.componentId === pin.componentId && p.pinId === pin.pinId)) return;
      if (markedOpen(tx.project).has(`${pin.componentId}/${pin.pinId}`)) return tx.abort(`${findPin(tx.project, pin)?.label} is marked no-connect. Take the mark off first.`);
      // Moving to another net leaves the old wires behind.
      if (findNetOfPin(tx.project.connectivity, pin)) freePin(tx, pin, report, newId);
      tx.update('connectivity', (c) => {
        const next = connectPin(c, netId, { componentId: pin.componentId, pinId: pin.pinId });
        return next.ok ? next.value : tx.abort(next.error);
      });
    },
  },
  'pin.disconnect': {
    label: 'Disconnect pin',
    authority: 'connectivity',
    run(tx, { pin }, report, { newId }) {
      report.detail = [findPin(tx.project, pin)?.label, findNetOfPin(tx.project.connectivity, pin)?.name].filter(Boolean).join(' from ');
      freePin(tx, pin, report, newId);
    },
  },
  'domain.create': {
    label: 'Add electrical domain',
    authority: 'connectivity',
    run(tx, { name, isolated, nominalVoltage, voltageRange }, report, { newId }) {
      const clean = cleanName(tx, 'A domain', name, tx.project.connectivity.domains.map((d) => d.name));
      const id = newId('dom');
      tx.update('connectivity', (c) => ({ ...c, domains: [...c.domains, { id, name: clean, isolated, ...(nominalVoltage !== undefined && { nominalVoltage }), ...(voltageRange && { voltageRange }) }] }));
      report.createdId = id;
      report.detail = clean;
    },
  },
  'domain.update': {
    label: 'Edit electrical domain',
    authority: 'connectivity',
    run(tx, { domainId, name, isolated, ...volts }, report) {
      const current = tx.project.connectivity.domains.find((d) => d.id === domainId);
      if (!current) return tx.abort('That domain does not exist.');
      const next: ElectricalDomain = { ...current, ...(isolated !== undefined && { isolated }) };
      if (name !== undefined) next.name = cleanName(tx, 'A domain', name, tx.project.connectivity.domains.filter((d) => d !== current).map((d) => d.name));
      if (volts.nominalVoltage === null) delete next.nominalVoltage;
      else if (volts.nominalVoltage !== undefined) next.nominalVoltage = volts.nominalVoltage;
      if (volts.voltageRange === null) delete next.voltageRange;
      else if (volts.voltageRange) {
        if (volts.voltageRange.min > volts.voltageRange.max) return tx.abort('The lowest voltage is above the highest.');
        next.voltageRange = volts.voltageRange;
      }
      tx.update('connectivity', (c) => ({ ...c, domains: c.domains.map((d) => (d.id === domainId ? next : d)) }));
      report.detail = next.name;
    },
  },
  'domain.remove': {
    label: 'Delete electrical domain',
    authority: 'connectivity',
    run(tx, { domainId }, report) {
      const domain = tx.project.connectivity.domains.find((d) => d.id === domainId);
      if (!domain) return tx.abort('That domain does not exist.');
      const held = tx.project.connectivity.nets.filter((n) => n.domainId === domainId).length;
      if (held) report.notices.push(`${held} ${held === 1 ? 'net has' : 'nets have'} no domain now.`);
      tx.update('connectivity', (c) => ({
        ...c,
        domains: c.domains.filter((d) => d.id !== domainId),
        nets: c.nets.map((n) => {
          if (n.domainId !== domainId) return n;
          const { domainId: _gone, ...rest } = n;
          return rest;
        }),
      }));
      report.detail = domain.name;
    },
  },
  'footprint.add': {
    label: 'Add footprint',
    authority: 'shapes',
    run(tx, { footprint }, report) {
      const embedded = embedVersioned(tx.project.shapes.footprints, footprint);
      if (!embedded.ok) return tx.abort(embedded.error);
      if (embedded.value.keptVersion !== null) report.notices.push(`This project keeps version ${embedded.value.keptVersion} of ${footprint.name}.`);
      tx.update('shapes', (s) => ({ ...s, footprints: embedded.value.items }));
      report.createdId = footprint.id;
      report.detail = footprint.name;
    },
  },
  'symbol.add': {
    label: 'Add symbol',
    authority: 'shapes',
    run(tx, { symbol }, report) {
      const embedded = embedVersioned(tx.project.shapes.symbols, symbol);
      if (!embedded.ok) return tx.abort(embedded.error);
      if (embedded.value.keptVersion !== null) report.notices.push(`This project keeps version ${embedded.value.keptVersion} of ${symbol.name}.`);
      tx.update('shapes', (s) => ({ ...s, symbols: embedded.value.items }));
      report.createdId = symbol.id;
      report.detail = symbol.name;
    },
  },
  'placement.add': {
    label: 'Place part on board',
    authority: 'pcb',
    run(tx, { componentId, ...spot }, report, { newId }) {
      report.createdId = putOnBoard(tx, componentId, spot, newId);
      report.detail = `${findComponent(tx, componentId).reference} at ${spotName(spot.position)}`;
    },
  },
  'placement.update': {
    label: 'Move part on board',
    authority: 'pcb',
    run(tx, { placementId, position, rotation, side, locked }, report) {
      const { placement, reference } = findPlacement(tx, placementId);
      const moves = position !== undefined || rotation !== undefined || side !== undefined;
      if (moves && placement.locked && locked !== false) return tx.abort(`${reference} is locked. Unlock it first.`);
      const next: Placement = {
        ...placement,
        ...(position !== undefined && { position }),
        ...(rotation !== undefined && { rotation: wholeTurn(rotation) }),
        ...(side !== undefined && { side }),
        ...(locked !== undefined && { locked }),
      };
      const same = next.position.x === placement.position.x && next.position.y === placement.position.y && next.rotation === placement.rotation && next.side === placement.side && next.locked === placement.locked;
      if (same) return;
      tx.update('pcb', (p) => ({ ...p, footprints: p.footprints.map((f) => (f.id === placementId ? next : f)) }));
      report.detail = [
        reference,
        (next.position.x !== placement.position.x || next.position.y !== placement.position.y) && `to ${spotName(next.position)}`,
        next.rotation !== placement.rotation && `turned to ${Number(next.rotation.toFixed(2))}°`,
        next.side !== placement.side && `moved to the ${next.side}`,
        next.locked !== placement.locked && (next.locked ? 'locked' : 'unlocked'),
      ]
        .filter(Boolean)
        .join(', ');
    },
  },
  'placement.remove': {
    label: 'Take part off board',
    authority: 'pcb',
    run(tx, { placementId }, report) {
      const { placement, reference } = findPlacement(tx, placementId);
      if (placement.locked) return tx.abort(`${reference} is locked. Unlock it first.`);
      tx.update('pcb', (p) => ({ ...p, footprints: p.footprints.filter((f) => f.id !== placementId) }));
      report.detail = reference;
    },
  },
  'board.update': {
    label: 'Edit board',
    authority: 'pcb',
    run(tx, { outline, corners, thickness, copperLayers, stackup, appearance }, report) {
      const said: string[] = [];
      if (outline !== undefined) {
        const problem = outlineProblem(outline);
        if (problem) return tx.abort(problem);
        tx.update('pcb', (p) => ({ ...p, outline }));
        said.push('outline changed');
      }
      if (corners !== undefined) {
        tx.update('pcb', ({ corners: _old, ...p }) => ({ ...p, ...(corners && { corners }) }));
        said.push(corners ? `${corners.style} corners, ${length(corners.size)}` : 'square corners');
      }
      if (copperLayers !== undefined && copperLayers !== countCopperLayers(tx.project.pcb)) {
        if (!COPPER_LAYER_COUNTS.includes(copperLayers)) return tx.abort('A board can have 2, 4, 6, 8, 10 or 12 copper layers.');
        if (tx.project.pcb.stackup && !stackup) report.notices.push('The layer thicknesses you entered were for another number of layers, so they were cleared.');
        const next = setCopperLayerCount(tx.project.pcb, copperLayers);
        if (!next.ok) return tx.abort(next.error);
        tx.update('pcb', () => next.value);
        said.push(`${copperLayers} copper layers`);
      }
      if (thickness !== undefined && thickness !== tx.project.pcb.thickness) {
        if (!(thickness >= mm(0.2) && thickness <= mm(10))) return tx.abort('A board can be 0.2 to 10 mm thick.');
        if (stackup) return tx.abort('The layer thicknesses already set how thick the board is.');
        if (tx.project.pcb.stackup) report.notices.push('The layer thicknesses you entered no longer add up, so they were cleared.');
        tx.update('pcb', ({ stackup: _old, ...p }) => ({ ...p, thickness }));
        said.push(`${length(thickness)} thick`);
      }
      if (stackup === null) {
        tx.update('pcb', ({ stackup: _old, ...p }) => p);
        said.push('layer thicknesses cleared');
      } else if (stackup) {
        const copper = countCopperLayers(tx.project.pcb);
        if (stackup.copper.length !== copper || stackup.dielectrics.length !== copper - 1) return tx.abort(`This board needs ${copper} copper thicknesses and ${copper - 1} between them.`);
        const total = stackupThickness(stackup);
        if (!(total >= mm(0.2) && total <= mm(10))) return tx.abort('The layers must add up to between 0.2 and 10 mm.');
        tx.update('pcb', (p) => ({ ...p, stackup, thickness: total }));
        said.push(`layer thicknesses, ${length(total)} in all`);
      }
      if (appearance !== undefined) {
        tx.update('pcb', (p) => ({ ...p, appearance: { ...(p.appearance ?? DEFAULT_APPEARANCE), ...appearance } }));
        said.push(Object.values(appearance).join(', ').replaceAll('_', ' '));
      }
      report.detail = said.join('; ') || null;
    },
  },
  'board.sync': {
    label: 'Update board from schematic',
    authority: 'pcb',
    run(tx, { place, removeCopper = [], accept }, report, { newId, now }) {
      const found = compareBoard(tx.project);
      // Conflicts are named, so one that appeared after the person looked is not waved through.
      const unseen = found.conflicts.filter((c) => !accept.includes(c.id));
      if (unseen.length) return tx.abort('Look at these first.', unseen.map((c) => c.message));
      const stray = found.conflicts.filter((c) => c.copper && removeCopper.includes(c.id));
      if (stray.length !== new Set(removeCopper).size) return tx.abort('That copper is not in the way any more. Look at the list again.');
      if (stray.length) {
        const gone = new Set(stray.flatMap(({ copper }) => [...copper!.tracks, ...copper!.vias, ...copper!.zones]));
        const keep = <T extends { id: string }>(items: T[]) => items.filter((i) => !gone.has(i.id));
        tx.update('pcb', (p) => ({ ...p, tracks: keep(p.tracks), vias: keep(p.vias), zones: keep(p.zones) }));
      }
      const parts = place.map((id) => waitingParts(tx.project).find((w) => w.component.id === id) ?? tx.abort('One of those parts is already on the board, or is not for it. Look at the list again.'));
      const spots = findRoom(tx.project, parts.map((w) => (w.footprint && w.definition ? roomOf(w.definition, w.footprint, w.component.packageId) : tx.abort(`${w.component.reference} has no footprint, so it cannot go on the board yet.`))));
      parts.forEach((w, i) => putOnBoard(tx, w.component.id, { position: spots[i]! }, newId));
      const synced = boardSync(tx.project, now());
      tx.update('pcb', (p) => ({ ...p, synced }));
      const pieces = stray.reduce((n, { copper }) => n + copper!.tracks.length + copper!.vias.length + copper!.zones.length, 0);
      report.detail = [parts.length && `placed ${parts.slice(0, 6).map((w) => w.component.reference).join(', ')}${parts.length > 6 ? ` and ${parts.length - 6} more` : ''}`, pieces && `took off ${pieces} pieces of copper`].filter(Boolean).join('; ') || 'nothing to place';
    },
  },
  'mounting_hole.add': {
    label: 'Add mounting hole',
    authority: 'mechanical',
    run(tx, { position, diameter }, report, { newId }) {
      checkHole(tx, diameter);
      const id = newId('hol');
      tx.update('mechanical', (m) => ({ ...m, mountingHoles: [...m.mountingHoles, { id, position, diameter }] }));
      report.createdId = id;
      report.detail = `${length(diameter)} at ${spotName(position)}`;
    },
  },
  'mounting_hole.update': {
    label: 'Edit mounting hole',
    authority: 'mechanical',
    run(tx, { holeId, position, diameter }, report) {
      const hole = findHole(tx, holeId);
      const next = { ...hole, ...(position && { position }), ...(diameter !== undefined && { diameter }) };
      checkHole(tx, next.diameter);
      tx.update('mechanical', (m) => ({ ...m, mountingHoles: m.mountingHoles.map((h) => (h.id === holeId ? next : h)) }));
      report.detail = `${length(next.diameter)} at ${spotName(next.position)}`;
    },
  },
  'mounting_hole.remove': {
    label: 'Delete mounting hole',
    authority: 'mechanical',
    run(tx, { holeId }, report) {
      const hole = findHole(tx, holeId);
      tx.update('mechanical', (m) => ({ ...m, mountingHoles: m.mountingHoles.filter((h) => h.id !== holeId) }));
      report.detail = `${length(hole.diameter)} at ${spotName(hole.position)}`;
    },
  },
  'design_rule.create': {
    label: 'Add design rule',
    authority: 'designRules',
    run(tx, { name, kind, minimum, scope, targetId }, report, { newId, now }) {
      const clean = cleanName(tx, 'A design rule', name, tx.project.designRules.map((r) => r.name));
      const id = newId('rul');
      const at = now();
      tx.update('designRules', (rules) => [
        ...rules,
        { id, createdAt: at, updatedAt: at, name: clean, kind, minimum, scope, ...(targetId !== undefined && { targetId }), enabled: true },
      ]);
      report.createdId = id;
      report.detail = clean;
    },
  },
  'design_rule.update': {
    label: 'Edit design rule',
    authority: 'designRules',
    run(tx, { ruleId, name, minimum, enabled }, report, { now }) {
      const current = tx.project.designRules.find((r) => r.id === ruleId);
      if (!current) return tx.abort('That design rule does not exist.');
      const next = { ...current, updatedAt: now(), ...(minimum !== undefined && { minimum }), ...(enabled !== undefined && { enabled }) };
      if (name !== undefined) next.name = cleanName(tx, 'A design rule', name, tx.project.designRules.filter((r) => r !== current).map((r) => r.name));
      tx.update('designRules', (rules) => rules.map((r) => (r.id === ruleId ? next : r)));
      report.detail = [next.name, enabled !== undefined && (enabled ? 'turned on' : 'turned off')].filter(Boolean).join(', ');
    },
  },
  'guardrails.profile': {
    label: 'Choose manufacturing profile',
    authority: 'guardrails',
    run(tx, { profile }, report) {
      const chosen: FabProfile | null | undefined = typeof profile === 'string' ? structuredClone(FAB_PROFILES.find((p) => p.id === profile)) : profile && { id: 'custom', name: profile.name.trim(), limits: profile.limits };
      if (chosen === undefined) return tx.abort('That profile does not exist.');
      if (chosen && !chosen.name) return tx.abort('A profile needs a name.');
      if (chosen && !Object.values(chosen.limits).some((v) => v !== undefined)) return tx.abort('Enter at least one limit.');
      tx.update('guardrails', ({ profile: _old, ...g }) => ({ ...g, ...(chosen && { profile: chosen }) }));
      report.detail = chosen?.name ?? 'none';
    },
  },
  'guardrails.severity': {
    label: 'Change how a check is reported',
    authority: 'guardrails',
    run(tx, { ruleId, severity }, report) {
      const rule = CORE_RULES.find((r) => r.id === ruleId);
      if (!rule) return tx.abort('That check does not exist.');
      if (isLocked(rule)) return tx.abort(`“${rule.title}” guards against damage or harm, so it cannot be changed.`);
      const own = severity === null || severity === rule.severity;
      tx.update('guardrails', (g) => ({ ...g, severities: [...g.severities.filter((s) => s.ruleId !== ruleId), ...(own ? [] : [{ ruleId, severity: severity! }])] }));
      report.detail = `${rule.title}: ${own ? 'as the app sets it' : severity === 'muted' ? 'muted' : severity}`;
    },
  },
  'design_rule.remove': {
    label: 'Delete design rule',
    authority: 'designRules',
    run(tx, { ruleId }, report) {
      report.detail = tx.project.designRules.find((r) => r.id === ruleId)?.name ?? null;
      if (!tx.project.designRules.some((r) => r.id === ruleId)) return tx.abort('That design rule does not exist.');
      tx.update('designRules', (rules) => rules.filter((r) => r.id !== ruleId));
    },
  },
  'fault.create': {
    label: 'Add test fault',
    authority: 'faults',
    run(tx, { name, kind, pin, netIds = [], componentId, parameters = {} }, report, { newId, now }) {
      const clean = cleanName(tx, 'A test fault', name, tx.project.faults.map((f) => f.name));
      const problem = faultProblem({ kind, pin, netIds, componentId });
      if (problem) return tx.abort(problem);
      const id = newId('flt');
      const at = now();
      tx.update('faults', (faults) => [
        ...faults,
        { id, createdAt: at, updatedAt: at, name: clean, kind, ...(pin && { pin }), netIds, ...(componentId !== undefined && { componentId }), parameters, enabled: true },
      ]);
      report.createdId = id;
      report.detail = clean;
    },
  },
  'fault.remove': {
    label: 'Delete test fault',
    authority: 'faults',
    run(tx, { faultId }, report) {
      report.detail = tx.project.faults.find((f) => f.id === faultId)?.name ?? null;
      if (!tx.project.faults.some((f) => f.id === faultId)) return tx.abort('That test fault does not exist.');
      tx.update('faults', (faults) => faults.filter((f) => f.id !== faultId));
    },
  },
  'manufacturing_job.create': {
    label: 'Add manufacturing job',
    authority: 'manufacturing',
    run(tx, { name, outputs, boardQuantity, finish, notes }, report, { newId, now }) {
      const clean = cleanName(tx, 'A manufacturing job', name, tx.project.manufacturing.jobs.map((j) => j.name));
      const checks = validateProject(tx.project);
      const blocked = checks.counts.error > 0 || checks.failedRules.length > 0;
      if (blocked) report.notices.push('The checks found errors, so this job is blocked.');
      const muted = (checks.muted ?? []).reduce((n, m) => n + m.count, 0);
      if (muted) report.notices.push(`${muted} ${muted === 1 ? 'finding is' : 'findings are'} muted in this project and did not count.`);
      const id = newId('job');
      const at = now();
      tx.update('manufacturing', (m) => ({
        ...m,
        jobs: [
          ...m.jobs,
          {
            id,
            createdAt: at,
            updatedAt: at,
            name: clean,
            status: blocked ? 'blocked' : 'draft',
            projectRevision: tx.project.revision,
            outputs,
            boardQuantity,
            finish,
            ...(notes !== undefined && { notes }),
          },
        ],
      }));
      report.createdId = id;
      report.detail = clean;
    },
  },
};
