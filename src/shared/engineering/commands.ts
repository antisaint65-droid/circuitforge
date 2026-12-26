import type { ComponentDefinition, ComponentInstance } from '../components/model';
import { embedDefinition, embedVersioned, type PinMap } from '../components/ownership';
import { assessConnection, findPin, type ConnectionDecision, type ConnectionDiagnostic } from '../connectivity/connection';
import type { Net, PinRef } from '../connectivity/model';
import type { MergeDiagnostic, MergeResolution } from '../connectivity/netMerge';
import { connectPin, disconnectPin, findNetOfPin, removeComponentPins } from '../connectivity/operations';
import type { ManufacturingJob } from '../manufacturing/model';
import type { DesignRule } from '../pcb/designRules';
import { mergeProjectNets, updateProjectDefinition } from '../project/commands';
import type { DesignSlice, ProjectDocument } from '../project/model';
import type { Transaction } from '../project/transaction';
import type { Footprint, SymbolShape } from '../shapes/model';
import { type Fault, faultProblem } from '../simulation/fault';
import { validateProject } from '../validation/engine';

/** What each command needs. A command's `type` picks its payload, so a mismatch does not compile. */
export interface CommandPayloads {
  /** Copies the definition into the project if needed. Without `reference`, the next free one is used. */
  'component.add': { definition: ComponentDefinition; reference?: string; value?: string; parameters?: Record<string, string> };
  'component.update': { componentId: string } & Partial<Pick<ComponentInstance, 'reference' | 'value' | 'parameters' | 'doNotPopulate'>>;
  /** Also removes its symbols, footprint, connections and firmware pin mappings. */
  'component.remove': { componentId: string };
  /** Moves the project to another published version of a part. */
  'definition.update': { definition: ComponentDefinition; pinMap?: PinMap };
  'net.create': { name: string } & Partial<NetSettings>;
  /** `null` clears a setting back to "not stated". */
  'net.update': { netId: string; name?: string } & NetChanges;
  /** Refused while wires, tracks or anything else still use the net. */
  'net.remove': { netId: string };
  'net.merge': { intoId: string; fromId: string; resolution?: MergeResolution };
  'pin.connect': { netId: string; pin: PinRef; approve?: ConnectionDecision[] };
  'pin.disconnect': { pin: PinRef };
  'domain.create': { name: string; isolated: boolean };
  'footprint.add': { footprint: Footprint };
  'symbol.add': { symbol: SymbolShape };
  'design_rule.create': Pick<DesignRule, 'name' | 'kind' | 'minimum' | 'scope' | 'targetId'>;
  'design_rule.remove': { ruleId: string };
  'fault.create': Pick<Fault, 'name' | 'kind'> & Partial<Pick<Fault, 'pin' | 'netIds' | 'componentId' | 'parameters'>>;
  'fault.remove': { faultId: string };
  /** Records an intended run. Its status is `blocked` if checks find errors. */
  'manufacturing_job.create': Pick<ManufacturingJob, 'name' | 'outputs' | 'boardQuantity' | 'finish'> & { notes?: string };
}
type NetSettings = Required<Pick<Net, 'kind' | 'netClassId' | 'nominalVoltage' | 'voltageRange' | 'domainId'>>;
type NetChanges = Partial<Pick<NetSettings, 'kind' | 'netClassId'>> & {
  [K in 'nominalVoltage' | 'voltageRange' | 'domainId']?: NetSettings[K] | null;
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

/** Where a net is still used, in plain words. */
function usesOfNet(doc: ProjectDocument, netId: string): string[] {
  const uses = (items: readonly { netId: string }[]) => items.filter((item) => item.netId === netId).length;
  const counts: [string, number][] = [
    ['schematic wires', doc.schematic.sheets.reduce((n, s) => n + uses(s.wires), 0)],
    ['schematic labels', doc.schematic.sheets.reduce((n, s) => n + uses(s.labels), 0)],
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
  'component.add': {
    label: 'Add part',
    authority: 'components',
    run(tx, { definition, reference, value = '', parameters = {} }, report, { newId }) {
      const embedded = embedDefinition(tx.project.definitions, definition);
      if (!embedded.ok) return tx.abort(embedded.error);
      if (embedded.value.keptVersion !== null) {
        report.notices.push(`This project keeps version ${embedded.value.keptVersion} of ${definition.name}. Update the part to use version ${definition.version}.`);
      }
      const { components } = tx.project;
      const name =
        reference === undefined
          ? nextReference(components, definition.referencePrefix)
          : cleanName(tx, 'A part', reference, components.map((c) => c.reference));
      const id = newId('cmp');
      tx.update('definitions', () => embedded.value.definitions);
      tx.update('components', (list) => [
        ...list,
        { id, definitionId: definition.id, reference: name, value, parameters, doNotPopulate: false },
      ]);
      report.createdId = id;
      report.detail = [name, value, definition.name].filter(Boolean).join(', ');
    },
  },
  'component.update': {
    label: 'Edit part',
    authority: 'components',
    run(tx, { componentId, reference, value, parameters, doNotPopulate }, report) {
      const current = findComponent(tx, componentId);
      const others = tx.project.components.filter((c) => c.id !== componentId).map((c) => c.reference);
      const next: ComponentInstance = {
        ...current,
        ...(reference !== undefined && { reference: cleanName(tx, 'A part', reference, others) }),
        ...(value !== undefined && { value }),
        ...(parameters !== undefined && { parameters }),
        ...(doNotPopulate !== undefined && { doNotPopulate }),
      };
      tx.update('components', (list) => list.map((c) => (c.id === componentId ? next : c)));
      report.detail = [
        current.reference,
        next.reference !== current.reference && `renamed to ${next.reference}`,
        next.value !== current.value && `value ${next.value || 'cleared'}`,
        parameters !== undefined && 'parameters changed',
        next.doNotPopulate !== current.doNotPopulate && (next.doNotPopulate ? 'marked do not fit' : 'marked to fit'),
      ]
        .filter(Boolean)
        .join(', ');
    },
  },
  'component.remove': {
    label: 'Delete part',
    authority: 'components',
    run(tx, { componentId }, report) {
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
      tx.update('connectivity', (c) => removeComponentPins(c, componentId));
      tx.update('schematic', (s) => ({
        ...s,
        sheets: s.sheets.map((sheet) => ({ ...sheet, symbols: sheet.symbols.filter((x) => x.componentId !== componentId) })),
      }));
      tx.update('pcb', (p) => ({ ...p, footprints: p.footprints.filter((x) => x.componentId !== componentId) }));
      tx.update('components', (list) => list.filter((c) => c.id !== componentId));
    },
  },
  'definition.update': {
    label: 'Update part version',
    authority: 'definitions',
    run(tx, { definition, pinMap }, report) {
      const from = tx.project.definitions.find((d) => d.id === definition.id)?.version;
      updateProjectDefinition(definition, pinMap).run(tx);
      report.detail = `${definition.name}, version ${from} to ${definition.version}`;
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
      if (name !== undefined) next.name = cleanName(tx, 'A net', name, others);
      for (const key of ['kind', 'netClassId', 'nominalVoltage', 'voltageRange', 'domainId'] as const) {
        if (changes[key] === null) delete next[key];
        else if (changes[key] !== undefined) next[key] = changes[key];
      }
      tx.update('connectivity', (c) => ({ ...c, nets: c.nets.map((n) => (n.id === netId ? (next as Net) : n)) }));
      const words = { kind: 'kind', netClassId: 'net class', nominalVoltage: 'voltage', voltageRange: 'voltage limits', domainId: 'domain' };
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
    run(tx, { netId, pin, approve }, report) {
      const problems = assessConnection(tx.project, netId, pin, approve);
      report.diagnostics.push(...problems);
      if (problems.length) return tx.abort(problems.map((p) => p.message).join(' '));
      report.detail = `${findPin(tx.project, pin)?.label} to ${findNet(tx, netId).name}`;
      if (findNet(tx, netId).pins.some((p) => p.componentId === pin.componentId && p.pinId === pin.pinId)) return;
      tx.update('connectivity', (c) => {
        const next = connectPin(c, netId, { componentId: pin.componentId, pinId: pin.pinId });
        return next.ok ? next.value : tx.abort(next.error);
      });
    },
  },
  'pin.disconnect': {
    label: 'Disconnect pin',
    authority: 'connectivity',
    run(tx, { pin }, report) {
      report.detail = [findPin(tx.project, pin)?.label, findNetOfPin(tx.project.connectivity, pin)?.name].filter(Boolean).join(' from ');
      tx.update('connectivity', (c) => disconnectPin(c, pin));
    },
  },
  'domain.create': {
    label: 'Add electrical domain',
    authority: 'connectivity',
    run(tx, { name, isolated }, report, { newId }) {
      const clean = cleanName(tx, 'A domain', name, tx.project.connectivity.domains.map((d) => d.name));
      const id = newId('dom');
      tx.update('connectivity', (c) => ({ ...c, domains: [...c.domains, { id, name: clean, isolated }] }));
      report.createdId = id;
      report.detail = clean;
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
