import type { ComponentDefinition, ComponentInstance, Pin } from '../components/model';
import { footprintRefOf, packageOf, padNumbersOf } from '../components/packages';
import type { Net, PinRef } from '../connectivity/model';
import { findUnconnectedPins } from '../connectivity/connection';
import { formatLength } from '../core/units';
import { type CopperConflict, findCopperConflicts } from '../pcb/copper';
import { minimumFor } from '../pcb/designRules';
import type { ProjectDocument } from '../project/model';
import { drawingFaults, markedOpen } from '../schematic/graph';
import type { Rule, Subject } from './model';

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

const duplicates = (ids: string[]): string[] => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];

export const CORE_RULES: readonly Rule[] = [
  {
    id: 'missing-definition',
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
      const broken: ReturnType<Rule['check']> = [];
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
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares pin types only. Open-collector and tri-state outputs, which may share a net, are not flagged.',
    check: (doc) => {
      const index = indexOf(doc);
      return doc.connectivity.nets.flatMap((net) => {
        const drivers = resolvePins(index, net).filter((p) => p.pin.type === 'output' || p.pin.type === 'power_out');
        return drivers.length > 1
          ? [{ message: `${drivers.map(pinLabel).join(' and ')} both drive ${net.name}.`, subjects: [ofNet(net)] }]
          : [];
      });
    },
  },
  {
    id: 'unpowered-input',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Looks for a power output on the same net. It does not check that the voltage or current is right.',
    check: (doc) => {
      const index = indexOf(doc);
      return doc.connectivity.nets.flatMap((net) => {
        const pins = resolvePins(index, net);
        const needs = pins.filter((p) => p.pin.type === 'power_in');
        return needs.length && !pins.some((p) => p.pin.type === 'power_out')
          ? [{ message: `Nothing supplies power to ${net.name}, which feeds ${pinLabel(needs[0]!)}.`, subjects: [ofNet(net)] }]
          : [];
      });
    },
  },
  {
    id: 'unconnected-pin',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Flags pins marked as required that connect to nothing, unless the schematic marks them as left open on purpose.',
    check: (doc) => {
      const { components } = indexOf(doc);
      const open = markedOpen(doc);
      return findUnconnectedPins(doc)
        .filter((pin) => pin.required && !open.has(`${pin.componentId}/${pin.pinId}`))
        .map((pin) => ({ message: `${pin.label} is not connected.`, subjects: [ofPart(components.get(pin.componentId)!)] }));
    },
  },
  {
    id: 'power-ground-short',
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
        const minimum = minimumFor('track_width', target, doc.pcb.designRules, doc.designRules);
        return track.width < minimum
          ? [
              {
                message: `A ${net?.name ?? 'track'} track is ${formatLength(track.width, 'mm')} wide; the minimum is ${formatLength(minimum, 'mm')}.`,
                subjects: [{ kind: 'track' as const, id: track.id, label: net?.name ?? 'track' }],
              },
            ]
          : [];
      });
    },
  },
  {
    id: 'via-drill-too-small',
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
        const minimum = minimumFor('via_drill', { netId: via.netId, netClass, layerIds }, doc.pcb.designRules, doc.designRules);
        return via.drill < minimum
          ? [
              {
                message: `A ${net?.name ?? 'via'} via has a ${formatLength(via.drill, 'mm')} hole; the minimum is ${formatLength(minimum, 'mm')}.`,
                subjects: [{ kind: 'via' as const, id: via.id, label: net?.name ?? 'via' }],
              },
            ]
          : [];
      });
    },
  },
  {
    id: 'copper-short',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Copper of two different nets touches. Covers tracks, vias and pads that have a footprint, but not zones.',
    check: (doc) =>
      findCopperConflicts(doc)
        .filter((c) => c.gap <= 1)
        .map((c) => ({ message: `Short circuit: ${c.a.label} touches ${c.b.label}.`, subjects: ofConflict(c) })),
  },
  {
    id: 'copper-clearance',
    domain: 'drc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Measures the gap between tracks, vias and pads of different nets. It does not cover zones or the board edge, and does not judge whether the limit suits the voltage.',
    check: (doc) =>
      findCopperConflicts(doc)
        .filter((c) => c.gap > 1)
        .map((c) => ({
          message: `${c.a.label.replace(/^a /, 'A ')} is ${formatLength(c.gap, 'mm')} from ${c.b.label}; the minimum is ${formatLength(c.required, 'mm')}.`,
          subjects: ofConflict(c),
        })),
  },
  {
    id: 'copper-not-checked',
    domain: 'drc',
    severity: 'info',
    assessment: 'definite',
    explanation: 'Lists copper that the short and clearance checks could not see.',
    check: (doc) => {
      const { components, definitions } = indexOf(doc);
      const shapes = new Set(doc.shapes.footprints.map((f) => f.id));
      const missing = doc.pcb.footprints.flatMap((placed) => {
        const part = components.get(placed.componentId);
        const definition = part && definitions.get(part.definitionId);
        const ref = definition && footprintRefOf(definition, part);
        return part && (ref === undefined || !shapes.has(ref)) ? [part] : [];
      });
      return [
        ...missing.map((part) => ({ message: `${part.reference} has no footprint shape, so its pads were not checked.`, subjects: [ofPart(part)] })),
        ...doc.pcb.zones.map((zone) => ({ message: 'A copper zone was not checked for shorts or clearance.', subjects: [ofItem(zone.id, 'zone')] })),
      ];
    },
  },
  {
    id: 'pin-without-pad',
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
    domain: 'drc',
    severity: 'info',
    assessment: 'definite',
    explanation: 'Board checks are incomplete until there is an outline.',
    check: (doc) =>
      doc.components.length > 0 && doc.pcb.outline.length < 3
        ? [{ message: 'The board shape has not been drawn yet.', subjects: [] }]
        : [],
  },
  {
    id: 'unsourced-specification',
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
    domain: 'safety',
    severity: 'info',
    assessment: 'definite',
    explanation: 'Voltage screening uses the voltage you enter. Without one, this net was not screened.',
    check: (doc) =>
      doc.connectivity.nets
        .filter((net) => net.kind === 'power' && net.nominalVoltage === undefined)
        .map((net) => ({ message: `${net.name} is a power net with no stated voltage, so it was not screened.`, subjects: [ofNet(net)] })),
  },
];

/** The rules a transaction enforces before it commits. */
export const GUARD_RULES: readonly Rule[] = CORE_RULES.filter((rule) => rule.guard);
