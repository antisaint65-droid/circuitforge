import type { ComponentDefinition, ComponentInstance, Pin } from '../components/model';
import { footprintRefOf, packageOf, padNumbersOf } from '../components/packages';
import type { Net, PinRef } from '../connectivity/model';
import { findUnconnectedPins } from '../connectivity/connection';
import { formatLength } from '../core/units';
import { type CopperConflict, findCopperConflicts } from '../pcb/copper';
import { limitFor } from '../pcb/designRules';
import { LIMIT_WORDS } from '../pcb/profiles';
import type { ProjectDocument } from '../project/model';
import { drawingFaults, markedOpen } from '../schematic/graph';
import { BOARD_RULES } from './boardRules';
import { CIRCUIT_RULES } from './circuitRules';
import { factsOf, isGroundName, kindOf, supplyRole } from './facts';
import type { Hit, ProjectRule, Subject } from './model';
import { RATING_RULES } from './ratingRules';

/**
 * DC voltage above which a net is flagged for review. It is the steady DC limit
 * for energy class ES1 in IEC 62368-1, borrowed as a screening threshold. It is
 * not a safety verdict: lower voltages can still burn, start fires or, in wet
 * or medical settings, injure.
 */
export const HAZARDOUS_DC_VOLTS = 60;

interface Index {
  components: Map<string, ComponentInstance>;
  definitions: Map<string, ComponentDefinition>;
  nets: Map<string, Net>;
}
const indexes = new WeakMap<ProjectDocument, Index>();
/** Built once per run of the checks and shared by the rules, instead of a search per pin. */
function indexOf(doc: ProjectDocument): Index {
  // Only a frozen document is certain not to change under its index.
  const cached = Object.isFrozen(doc) ? indexes.get(doc) : undefined;
  if (cached) return cached;
  const index: Index = {
    components: new Map(doc.components.map((c) => [c.id, c])),
    definitions: new Map(doc.definitions.map((d) => [d.id, d])),
    nets: new Map(doc.connectivity.nets.map((n) => [n.id, n])),
  };
  indexes.set(doc, index);
  return index;
}

function resolvePin({ components, definitions }: Index, ref: PinRef): { reference: string; pin: Pin } | null {
  const component = components.get(ref.componentId);
  const pin = component && definitions.get(component.definitionId)?.pins.find((p) => p.id === ref.pinId);
  return component && pin ? { reference: component.reference, pin } : null;
}
const resolvePins = (index: Index, net: Net) => net.pins.flatMap((ref) => resolvePin(index, ref) ?? []);
const pinLabel = (p: { reference: string; pin: Pin }) => `${p.reference} pin ${p.pin.number}`;
const ofNet = (net: Net): Subject => ({ kind: 'net', id: net.id, label: net.name });
const ofPart = (c: ComponentInstance): Subject => ({ kind: 'component', id: c.id, label: c.reference });
const ofItem = (id: string, label: string): Subject => ({ kind: 'item', id, label });

const ofConflict = ({ a, b }: CopperConflict): Subject[] => [a, b].map(({ kind, id, label }) => ({ kind, id, label }));

const duplicates = (ids: string[]): string[] => {
  const seen = new Set<string>();
  return [...new Set(ids.filter((id) => seen.size === seen.add(id).size))];
};

const FIRST_RULES: readonly ProjectRule[] = [
  {
    id: 'missing-definition',
    title: 'Part details missing',
    why: 'Without its definition nothing knows which pins the part has, so no other check can judge it.',
    remedy: 'Add the part again from the library, or restore a checkpoint.',
    domain: 'integrity',
    severity: 'error',
    assessment: 'definite',
    guard: true,
    explanation: 'Every placed part must have its definition stored in the project.',
    check: (doc) => {
      const { definitions } = indexOf(doc);
      return doc.components
        .filter((c) => !definitions.has(c.definitionId))
        .map((c) => ({ message: `${c.reference} uses a part that is not in this project.`, subjects: [ofPart(c)] }));
    },
  },
  {
    id: 'duplicate-id',
    title: 'Two objects share an id',
    why: 'The app can no longer tell the two apart, so an edit could change the wrong one.',
    remedy: 'Restore a checkpoint from before this appeared.',
    domain: 'integrity',
    severity: 'error',
    assessment: 'definite',
    guard: true,
    explanation: 'Ids are how every studio refers to the same object, so each may be used once.',
    check: (doc) => {
      const { connectivity: c, pcb, schematic } = doc;
      const groups: Record<string, { id: string }[]> = {
        component: doc.components,
        definition: doc.definitions,
        net: c.nets,
        'net class': c.netClasses,
        domain: c.domains,
        'differential pair': c.differentialPairs,
        sheet: schematic.sheets,
        layer: pcb.layers,
        footprint: pcb.footprints,
        track: pcb.tracks,
        via: pcb.vias,
        zone: pcb.zones,
        simulation: doc.simulation.setups,
        'firmware target': doc.firmware.targets,
        symbol: doc.shapes.symbols,
        'footprint shape': doc.shapes.footprints,
        'design rule': doc.designRules,
        fault: doc.faults,
        'manufacturing job': doc.manufacturing.jobs,
      };
      return Object.entries(groups).flatMap(([what, items]) =>
        items.length < 2 || new Set(items.map((item) => item.id)).size === items.length
          ? []
          : duplicates(items.map((item) => item.id)).map((id) => ({
              message: `Two objects share the same ${what} id.`,
              subjects: [ofItem(id, `${what} ${id}`)],
            })),
      );
    },
  },
  {
    id: 'duplicate-reference',
    locked: true,
    title: 'Two parts share a name',
    why: 'People building or repairing the board cannot tell which part is meant.',
    remedy: 'Rename one of them.',
    domain: 'integrity',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Reference names such as R1 must be unique on a finished design.',
    check: (doc) => {
      const byReference = Map.groupBy(doc.components, (c) => c.reference);
      return [...byReference]
        .filter(([, parts]) => parts.length > 1)
        .map(([reference, parts]) => ({
          message: `${parts.length} parts are all named ${reference}.`,
          subjects: parts.map(ofPart),
        }));
    },
  },
  {
    id: 'dangling-pin',
    title: 'Connection to a missing pin',
    why: 'The net claims a connection that is not there.',
    remedy: 'Restore a checkpoint, or delete the net and connect it again.',
    domain: 'integrity',
    severity: 'error',
    assessment: 'definite',
    guard: true,
    explanation: 'Every pin on a net must belong to a part in the project.',
    check: (doc) => {
      const index = indexOf(doc);
      return doc.connectivity.nets
        .filter((net) => resolvePins(index, net).length !== net.pins.length)
        .map((net) => ({ message: `Net ${net.name} points at a pin that no longer exists.`, subjects: [ofNet(net)] }));
    },
  },
  {
    id: 'pin-on-two-nets',
    title: 'Pin on two nets',
    why: 'A pin is one piece of metal, so the two nets would be joined on the real board.',
    remedy: 'Restore a checkpoint, or disconnect the pin and connect it once.',
    domain: 'integrity',
    severity: 'error',
    assessment: 'definite',
    guard: true,
    explanation: 'A pin is one conductor, so it can be on only one net.',
    check: (doc) => {
      const uses = doc.connectivity.nets.flatMap((net) =>
        net.pins.map((p) => ({ net, key: `${p.componentId}/${p.pinId}` })),
      );
      return [...Map.groupBy(uses, (u) => u.key).values()]
        .filter((group) => group.length > 1)
        .map((group) => ({
          message: `One pin is on several nets: ${group.map((u) => u.net.name).join(', ')}.`,
          subjects: group.map((u) => ofNet(u.net)),
        }));
    },
  },
  {
    id: 'broken-link',
    title: 'Link to something missing',
    why: 'Whatever used the missing thing no longer means anything, and may be left out of the board.',
    remedy: 'Restore a checkpoint, or delete what is named here.',
    domain: 'integrity',
    severity: 'error',
    assessment: 'definite',
    guard: true,
    explanation: 'Wires, tracks, footprints, probes and pairs must refer to things that still exist.',
    check: (doc) => {
      const { components, nets } = indexOf(doc);
      const { connectivity: c, pcb, schematic } = doc;
      const classes = new Set(c.netClasses.map((k) => k.id));
      const domains = new Set(c.domains.map((d) => d.id));
      const layers = new Set(pcb.layers.map((l) => l.id));
      const targets = new Set(doc.firmware.targets.map((t) => t.id));
      const broken: Hit[] = [];
      const need = (exists: boolean, what: string, id: string, missing: string) => {
        if (!exists) broken.push({ message: `A ${what} refers to a ${missing} that does not exist.`, subjects: [ofItem(id, what)] });
      };
      for (const part of doc.components) {
        const definition = indexOf(doc).definitions.get(part.definitionId);
        need(part.packageId === undefined || !definition || packageOf(definition, part.packageId) !== undefined, 'part', part.id, 'package');
      }
      for (const net of c.nets) {
        need(classes.has(net.netClassId), 'net', net.id, 'net class');
        need(net.domainId === undefined || domains.has(net.domainId), 'net', net.id, 'domain');
      }
      for (const pair of c.differentialPairs) {
        need(nets.has(pair.positiveNetId) && nets.has(pair.negativeNetId), 'differential pair', pair.id, 'net');
      }
      for (const sheet of schematic.sheets) {
        for (const symbol of sheet.symbols) need(components.has(symbol.componentId), 'symbol', symbol.id, 'part');
        for (const wire of sheet.wires) need(nets.has(wire.netId), 'wire', wire.id, 'net');
        for (const label of sheet.labels) need(nets.has(label.netId), 'label', label.id, 'net');
        for (const junction of sheet.junctions ?? []) need(nets.has(junction.netId), 'junction', junction.id, 'net');
        for (const power of sheet.powers ?? []) need(nets.has(power.netId), 'power sign', power.id, 'net');
      }
      for (const fault of drawingFaults(doc)) broken.push({ message: fault.message, subjects: [ofItem(fault.id, 'drawing')] });
      for (const footprint of pcb.footprints) need(components.has(footprint.componentId), 'footprint', footprint.id, 'part');
      for (const via of pcb.vias) need(nets.has(via.netId), 'via', via.id, 'net');
      for (const [what, items] of [
        ['track', pcb.tracks],
        ['zone', pcb.zones],
      ] as const) {
        for (const item of items) {
          need(nets.has(item.netId), what, item.id, 'net');
          need(layers.has(item.layerId), what, item.id, 'layer');
        }
      }
      for (const probe of doc.simulation.setups.flatMap((s) => s.probes)) need(nets.has(probe.netId), 'probe', probe.id, 'net');
      for (const target of doc.firmware.targets) {
        need(target.componentId === undefined || components.has(target.componentId), 'firmware target', target.id, 'part');
      }
      for (const file of doc.firmware.files) need(targets.has(file.targetId), 'firmware file', file.path, 'target');
      for (const map of doc.firmware.pinMappings) {
        need(targets.has(map.targetId), 'pin mapping', map.signal, 'target');
        need(components.has(map.pin.componentId), 'pin mapping', map.signal, 'part');
      }
      const scopes = { net: nets, net_class: classes, layer: layers };
      for (const rule of doc.designRules) {
        need(rule.scope === 'board' || (rule.targetId !== undefined && scopes[rule.scope].has(rule.targetId)), 'design rule', rule.id, rule.scope.replace('_', ' '));
      }
      for (const fault of doc.faults) {
        need(fault.netIds.every((id) => nets.has(id)), 'test fault', fault.id, 'net');
        need(fault.componentId === undefined || components.has(fault.componentId), 'test fault', fault.id, 'part');
        need(fault.pin === undefined || resolvePin(indexOf(doc), fault.pin) !== null, 'test fault', fault.id, 'pin');
      }
      return broken;
    },
  },
  {
    id: 'output-conflict',
    title: 'Two outputs on one net',
    why: 'When one output drives high and the other low, a large current flows between them. Both parts can be damaged.',
    remedy: 'Disconnect one, or use outputs that are made to share a net.',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares pin types only. Open-collector and tri-state outputs, which may share a net, are not flagged, and neither are several legs of one output or shared grounds. Outputs of a single chip that are joined are only a recommendation.',
    check: (doc) => {
      const index = indexOf(doc);
      return doc.connectivity.nets.flatMap((net) => {
        // Pins of one part with one name are one output on several legs.
        const drivers = resolvePins(index, net).filter((p, i, all) => (p.pin.type === 'output' || p.pin.type === 'power_out') && all.findIndex((o) => o.reference === p.reference && o.pin.name === p.pin.name && o.pin.type === p.pin.type) === i);
        // Two supplies may share their ground, which their pins often call an output.
        const grounds = drivers.every((p) => p.pin.role === 'ground' || isGroundName(p.pin.name));
        return drivers.length > 1 && !grounds
          ? [
              {
                message: `${drivers.map(pinLabel).join(' and ')} both drive ${net.name}.`,
                subjects: [ofNet(net)],
                // Joining outputs of one chip for more current is a known trick, and only its datasheet says whether it may be done.
                ...(new Set(drivers.map((d) => d.reference)).size === 1 && { severity: 'warning' as const, assessment: 'heuristic' as const, remedy: 'Check in the datasheet that these outputs may be joined.' }),
              },
            ]
          : [];
      });
    },
  },
  {
    id: 'unpowered-input',
    title: 'Nothing supplies this net',
    why: 'A chip with no supply does not work.',
    remedy: 'Connect it to a supply, or to the connector that brings power in.',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Looks for a power output on the same net. It does not check that the voltage or current is right. Where the net reaches a connector, power may come in there, and this cannot tell. Ground nets are left out.',
    check: (doc) => {
      const facts = factsOf(doc);
      return doc.connectivity.nets.flatMap((net): Hit[] => {
        const pins = facts.pinsOf(net);
        const needs = pins.filter((p) => p.pin.type === 'power_in');
        if (!needs.length || net.kind === 'ground' || pins.some((p) => p.pin.type === 'power_out') || needs.every((p) => supplyRole(p.pin)?.role === 'ground')) return [];
        const [first] = needs;
        const feeds = `which feeds ${first!.component.reference} pin ${first!.pin.number}`;
        const inlet = pins.find((p) => p.kind === 'connector');
        return inlet
          ? [{ message: `${net.name}, ${feeds}, has no supply in this design. Power may come in through ${inlet.component.reference}.`, subjects: [ofNet(net)], severity: 'info', assessment: 'unverified', remedy: 'If it does, nothing needs to change.' }]
          : [{ message: `Nothing supplies power to ${net.name}, ${feeds}.`, subjects: [ofNet(net)] }];
      });
    },
  },
  {
    id: 'unconnected-pin',
    title: 'Pin not connected',
    why: 'A pin left open by mistake can stop the circuit working.',
    remedy: 'Connect it, or mark it no-connect if it is meant to stay open.',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Flags pins marked as required that connect to nothing, unless the schematic marks them as left open on purpose.',
    check: (doc) => {
      const { components, definitions } = indexOf(doc);
      const open = markedOpen(doc);
      // Supply pins have a stricter check of their own.
      const isSupply = (componentId: string, pinId: string) => {
        const definition = definitions.get(components.get(componentId)?.definitionId ?? '');
        const pin = definition?.pins.find((p) => p.id === pinId);
        return pin !== undefined && pin.type !== 'power_out' && supplyRole(pin) !== null && kindOf(definition!) !== 'connector';
      };
      return findUnconnectedPins(doc)
        .filter((pin) => pin.required && !open.has(`${pin.componentId}/${pin.pinId}`) && !isSupply(pin.componentId, pin.pinId))
        .map((pin) => ({ message: `${pin.label} is not connected.`, subjects: [ofPart(components.get(pin.componentId)!)] }));
    },
  },
  {
    id: 'power-ground-short',
    locked: true,
    title: 'Power shorted to ground',
    why: 'The supply would push as much current as it can. Parts, tracks or a battery can overheat or catch fire.',
    remedy: 'Take the wrong pin off this net.',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Looks for power and ground on one net, using the roles stated on pins and nets. It cannot see roles nobody stated.',
    check: (doc) => {
      const index = indexOf(doc);
      return doc.connectivity.nets.flatMap((net) => {
        const pins = resolvePins(index, net);
        const power = pins.find((p) => p.pin.role === 'power');
        const ground = pins.find((p) => p.pin.role === 'ground');
        const sides = [
          power ? pinLabel(power) : net.kind === 'power' ? `${net.name} (a power net)` : null,
          ground ? pinLabel(ground) : net.kind === 'ground' ? `${net.name} (a ground net)` : null,
        ];
        return sides[0] && sides[1]
          ? [{ message: `Short circuit on ${net.name}: it joins ${sides[0]} and ${sides[1]}.`, subjects: [ofNet(net)] }]
          : [];
      });
    },
  },
  {
    id: 'shorted-part',
    title: 'Part with all pins joined',
    why: 'The part does nothing, so something it was meant to do is missing.',
    remedy: 'Check which nets its pins belong on.',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Every pin of this part is on one net, so it does nothing. That is sometimes intended.',
    check: (doc) => {
      const netOf = new Map(doc.connectivity.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n] as const)));
      const { definitions } = indexOf(doc);
      return doc.components.flatMap((c) => {
        const pins = definitions.get(c.definitionId)?.pins ?? [];
        const net = pins[0] && netOf.get(`${c.id}/${pins[0].id}`);
        return net && pins.length > 1 && pins.every((p) => netOf.get(`${c.id}/${p.id}`) === net)
          ? [{ message: `${c.reference} is shorted: all of its pins are on ${net.name}.`, subjects: [ofPart(c), ofNet(net)] }]
          : [];
      });
    },
  },
  {
    id: 'pin-voltage-exceeded',
    locked: true,
    title: 'Voltage outside a pin’s limits',
    why: 'A pin outside its range can be damaged, or stop working properly.',
    remedy: 'Lower the voltage, add a level shifter or divider, or correct the figure.',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: "Compares a net's stated voltage with the range stated for each pin. It does not calculate real voltages.",
    check: (doc) => {
      const index = indexOf(doc);
      return doc.connectivity.nets.flatMap((net) => {
        const volts = net.nominalVoltage;
        if (volts === undefined) return [];
        return resolvePins(index, net)
          .filter(({ pin }) => pin.voltageRange && (volts < pin.voltageRange.min || volts > pin.voltageRange.max))
          .map((p) => ({
            message: `${net.name} is ${volts} V, but ${pinLabel(p)} allows ${p.pin.voltageRange!.min} V to ${p.pin.voltageRange!.max} V.`,
            subjects: [ofNet(net)],
          }));
      });
    },
  },
  {
    id: 'voltage-outside-limits',
    title: 'Voltage outside the net’s limits',
    why: 'The limits say what the parts on this net can take. Outside them, they may fail.',
    remedy: 'Correct the voltage or the limits.',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: "Compares a net's stated voltage with its stated limits. It does not calculate real voltages.",
    check: (doc) =>
      doc.connectivity.nets.flatMap((net) => {
        const { nominalVoltage: volts, voltageRange: range } = net;
        if (!range) return [];
        if (range.min > range.max) return [{ message: `${net.name} has a minimum voltage above its maximum.`, subjects: [ofNet(net)] }];
        return volts !== undefined && (volts < range.min || volts > range.max)
          ? [{ message: `${net.name} is ${volts} V, outside its limits of ${range.min} V to ${range.max} V.`, subjects: [ofNet(net)] }]
          : [];
      }),
  },
  {
    id: 'track-too-narrow',
    title: 'Track too narrow',
    why: 'A factory may not make it reliably, and thin tracks break or heat up more easily.',
    remedy: 'Make the track wider, or change the limit if your factory allows less.',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares each track with the strictest limit that applies to it. It does not calculate current or heating.',
    check: (doc) => {
      const { nets } = indexOf(doc);
      return doc.pcb.tracks.flatMap((track) => {
        const net = nets.get(track.netId);
        const netClass = doc.connectivity.netClasses.find((c) => c.id === net?.netClassId);
        const target = { netId: track.netId, netClass, layerIds: [track.layerId] };
        const { minimum, setBy } = limitFor(doc, 'track_width', target)!;
        return track.width < minimum
          ? [
              {
                message: `A ${net?.name ?? 'track'} track is ${formatLength(track.width, 'mm')} wide; the minimum is ${formatLength(minimum, 'mm')}${setBy ? `, set by ${setBy}` : ''}.`,
                subjects: [{ kind: 'track' as const, id: track.id, label: net?.name ?? 'track' }],
              },
            ]
          : [];
      });
    },
  },
  {
    id: 'via-drill-too-small',
    title: 'Via hole too small',
    why: 'A factory cannot drill a hole smaller than its finest drill.',
    remedy: 'Use a larger hole, or a factory that drills finer ones.',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares each via hole with the strictest limit that applies to it.',
    check: (doc) => {
      const { nets } = indexOf(doc);
      const layerIds = doc.pcb.layers.filter((l) => l.kind === 'copper').map((l) => l.id);
      return doc.pcb.vias.flatMap((via) => {
        const net = nets.get(via.netId);
        const netClass = doc.connectivity.netClasses.find((c) => c.id === net?.netClassId);
        const { minimum, setBy } = limitFor(doc, 'via_drill', { netId: via.netId, netClass, layerIds })!;
        return via.drill < minimum
          ? [
              {
                message: `A ${net?.name ?? 'via'} via has a ${formatLength(via.drill, 'mm')} hole; the minimum is ${formatLength(minimum, 'mm')}${setBy ? `, set by ${setBy}` : ''}.`,
                subjects: [{ kind: 'via' as const, id: via.id, label: net?.name ?? 'via' }],
              },
            ]
          : [];
      });
    },
  },
  {
    id: 'copper-short',
    heavy: true,
    locked: true,
    title: 'Copper of two nets touches',
    why: 'On the real board the two nets would be joined, whatever the schematic says.',
    remedy: 'Move one of them apart, or correct the connection.',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Copper of two different nets touches. Covers tracks, vias and pads that have a footprint. Copper areas are compared by their outlines, in a check of their own.',
    check: (doc) =>
      findCopperConflicts(doc)
        .filter((c) => c.gap <= 1)
        .map((c) => ({ message: `Short circuit: ${c.a.label} touches ${c.b.label}.`, subjects: ofConflict(c), at: { point: c.at, layerId: c.layerId } })),
  },
  {
    id: 'copper-clearance',
    heavy: true,
    title: 'Copper too close',
    why: 'Small errors in etching, or a trace of solder, can join copper that is too close.',
    remedy: 'Move them apart, or change the limit if your factory allows less.',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Measures the gap between tracks, vias and pads of different nets. The fill of copper areas is not worked out yet, so gaps inside them are not measured. It does not judge whether the limit suits the voltage.',
    check: (doc) =>
      findCopperConflicts(doc)
        .filter((c) => c.gap > 1)
        .map((c) => ({
          message: `${c.a.label.replace(/^a /, 'A ')} is ${formatLength(c.gap, 'mm')} from ${c.b.label}; the minimum is ${formatLength(c.required, 'mm')}${c.setBy ? `, set by ${c.setBy}` : ''}.`,
          subjects: ofConflict(c),
          at: { point: c.at, layerId: c.layerId },
        })),
  },
  {
    id: 'copper-not-checked',
    title: 'Copper that was not checked',
    why: 'A short or a gap that is too small could be here without being reported.',
    remedy: 'Look it over yourself. Give parts a footprint, and choose a manufacturing profile to have holes and rings checked.',
    domain: 'drc',
    severity: 'info',
    assessment: 'unverified',
    explanation: 'Lists what the board checks could not see or had no limit for.',
    check: (doc) => {
      const { components, definitions } = indexOf(doc);
      const shapes = new Set(doc.shapes.footprints.map((f) => f.id));
      const unlimited = (['annular_ring', 'hole_spacing', 'hole_clearance'] as const).filter((k) => !doc.guardrails.profile?.limits[k] && !doc.designRules.some((r) => r.enabled && r.kind === k));
      const missing = doc.pcb.footprints.flatMap((placed) => {
        const part = components.get(placed.componentId);
        const definition = part && definitions.get(part.definitionId);
        const ref = definition && footprintRefOf(definition, part);
        return part && (ref === undefined || !shapes.has(ref)) ? [part] : [];
      });
      return [
        ...missing.map((part) => ({ message: `${part.reference} has no footprint shape, so its pads were not checked.`, subjects: [ofPart(part)] })),
        ...(doc.pcb.zones.length
          ? [
              {
                message: `The fill of ${doc.pcb.zones.length === 1 ? 'the copper area' : `${doc.pcb.zones.length} copper areas`} is not worked out yet, so the gaps inside ${doc.pcb.zones.length === 1 ? 'it' : 'them'} were not checked. Only ${doc.pcb.zones.length === 1 ? 'its outline was' : 'their outlines were'}.`,
                subjects: doc.pcb.zones.map((zone) => ofItem(zone.id, 'copper area')),
              },
            ]
          : []),
        ...(unlimited.length && (doc.pcb.vias.length || doc.pcb.tracks.length)
          ? [{ message: `Nobody has set a limit for ${unlimited.map((k) => LIMIT_WORDS[k].label.toLowerCase()).join(', ')}. Only clear faults were looked for there.`, subjects: [ofItem('limits', 'limits')] }]
          : []),
      ];
    },
  },
  {
    id: 'pin-without-pad',
    title: 'Pin with no pad',
    why: 'The pin cannot be soldered to anything, so its connection would be missing.',
    remedy: 'Choose a footprint that suits, or correct the pin and pad numbers.',
    domain: 'integrity',
    severity: 'warning',
    assessment: 'definite',
    explanation: "Matches pin numbers with pad numbers. It cannot tell whether the footprint is the right one for the part.",
    check: (doc) => {
      const shapes = new Map(doc.shapes.footprints.map((f) => [f.id, new Set(f.pads.map((p) => p.number))]));
      const used = Map.groupBy(doc.components, (c) => c.definitionId);
      return doc.definitions.flatMap((d) => {
        // Every package in use, or the default when nothing is placed yet.
        const chosen = new Set((used.get(d.id) ?? [{ packageId: undefined }]).map((c) => c.packageId));
        const lost = d.pins.filter((pin) =>
          [...chosen].some((packageId) => {
            const pads = shapes.get(footprintRefOf(d, { packageId }) ?? '');
            return pads && !padNumbersOf(pin, packageOf(d, packageId)).some((pad) => pads.has(pad));
          }),
        );
        return lost.length
          ? [
              {
                message: `The footprint for ${d.name} has no pad for pin ${lost.map((p) => p.number).join(', ')}.`,
                subjects: [{ kind: 'definition' as const, id: d.id, label: d.name }],
              },
            ]
          : [];
      });
    },
  },
  {
    id: 'no-board-outline',
    title: 'No board shape yet',
    why: 'Nothing can be checked against the edge, and a factory needs the shape to cut the board.',
    remedy: 'Draw the board’s shape in the 3D Studio, under Board.',
    domain: 'drc',
    severity: 'info',
    assessment: 'unverified',
    explanation: 'Board checks are incomplete until there is an outline.',
    check: (doc) =>
      doc.components.length > 0 && doc.pcb.outline.length < 3
        ? [{ message: 'The board shape has not been drawn yet.', subjects: [] }]
        : [],
  },
  {
    id: 'unsourced-specification',
    title: 'Figure with no source',
    why: 'Nobody can check it, so a wrong figure would go unnoticed.',
    remedy: 'Name the datasheet it came from, or mark it as your own.',
    domain: 'integrity',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'A figure marked as from the manufacturer should name the document it came from.',
    check: (doc) =>
      doc.definitions.flatMap((d) =>
        d.specifications
          .filter((spec) => spec.basis === 'manufacturer' && !spec.source?.trim())
          .map((spec) => ({
            message: `${d.name}: "${spec.name}" is marked as manufacturer data but names no source.`,
            subjects: [{ kind: 'definition' as const, id: d.id, label: d.name }],
          })),
      ),
  },
  {
    id: 'hazardous-voltage',
    locked: true,
    title: 'Hazardous voltage',
    why: 'A shock at this voltage can injure or kill, and arcs can start fires.',
    remedy: 'Have someone qualified review spacing, insulation and access before you build or power it.',
    domain: 'safety',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: `A screening check: it flags voltages above ${HAZARDOUS_DC_VOLTS} V DC, as entered by you. It ignores AC, current, stored energy, spacing and insulation, so a net it does not flag is not shown to be safe.`,
    check: (doc) =>
      doc.connectivity.nets.flatMap((net) => {
        const { nominalVoltage: volts, voltageRange: range } = net;
        if (volts !== undefined) {
          return Math.abs(volts) > HAZARDOUS_DC_VOLTS
            ? [
                {
                  message: `${net.name} is ${volts} V, high enough to injure. Review spacing, insulation and access.`,
                  subjects: [ofNet(net)],
                },
              ]
            : [];
        }
        const reach = range ? Math.max(Math.abs(range.min), Math.abs(range.max)) : 0;
        return reach > HAZARDOUS_DC_VOLTS
          ? [
              {
                message: `${net.name} has no stated voltage, and its limits reach ${reach} V. If it can get that high, it can injure.`,
                subjects: [ofNet(net)],
              },
            ]
          : [];
      }),
  },
  {
    id: 'voltage-not-stated',
    title: 'Supply with no stated voltage',
    why: 'Hazard, rating and logic checks all need the voltage, so they skip this net.',
    remedy: 'Enter the net’s voltage.',
    domain: 'safety',
    severity: 'info',
    assessment: 'unverified',
    explanation: 'Voltage screening uses the voltage you enter. Without one, this net was not screened.',
    check: (doc) =>
      doc.connectivity.nets
        .filter((net) => net.kind === 'power' && net.nominalVoltage === undefined)
        .map((net) => ({ message: `${net.name} is a power net with no stated voltage, so it was not screened.`, subjects: [ofNet(net)] })),
  },
];

/** Every rule for a project, in the order they are reported within a severity. */
export const CORE_RULES: readonly ProjectRule[] = [...FIRST_RULES, ...RATING_RULES, ...CIRCUIT_RULES, ...BOARD_RULES];

/** The rules a transaction enforces before it commits. */
export const GUARD_RULES: readonly ProjectRule[] = CORE_RULES.filter((rule) => rule.guard);
