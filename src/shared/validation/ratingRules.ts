import type { Characteristic, Limit } from '../components/characteristics';
import { characteristicName } from '../components/characteristics';
import type { ComponentDefinition, ComponentInstance } from '../components/model';
import { type Trust, TRUST_WORDS, trustOf } from '../components/provenance';
import { formatQuantity, parseQuantity } from '../core/quantity';
import type { Net } from '../connectivity/model';
import type { ProjectDocument } from '../project/model';
import { list, ofNet, ofPart, polarity, supplyOf, volts } from './circuitRules';
import { across, type Facts, factsOf } from './facts';
import type { Hit, ProjectRule, Subject } from './model';

/**
 * Compares what the project states with the ratings on record for each part.
 * Absolute maximum and recommended figures are never mixed, and a missing
 * figure is reported as missing, never filled in.
 */

interface Load {
  component: ComponentInstance;
  definition: ComponentDefinition;
  /** Any of these properties speaks for the figure. */
  properties: readonly string[];
  value: number;
  unit: string;
  /** What the figure is, to follow "U1 has": "a 12 V supply". */
  what: string;
  /** True when it was worked out from stated voltages and values. */
  calculated: boolean;
  subjects: Subject[];
  /** What a figure for this would be called, when none is on record. */
  wanted: string;
}

type Part = Facts['parts'][number];

/** Every figure the project states, or that follows from it by Ohm's law. */
function loadsOf(doc: ProjectDocument): Load[] {
  const facts = factsOf(doc);
  const loads: Load[] = [];
  for (const part of facts.parts) {
    if (part.component.doNotPopulate) continue;
    const { component, definition, kind } = part;
    const base = { component, definition, subjects: [ofPart(part)] };
    const supply = kind === 'connector' ? undefined : supplyOf(facts, part);
    if (supply) loads.push({ ...base, properties: ['supply_voltage', 'input_voltage'], value: supply.volts, unit: 'V', what: `a supply of ${volts(supply.volts)}`, calculated: false, subjects: [ofPart(part), ofNet(supply.net)], wanted: 'supply voltage limits' });
    const ends = definition.pins.length === 2 ? definition.pins.map((p) => facts.netOf(component.id, p.id)) : [];
    if (ends[0] && ends[1] && ends[0] !== ends[1]) twoPins(facts, part, ends[0], ends[1], base, loads);
    currents(facts, part, base, loads);
  }
  return loads;
}

function twoPins(facts: Facts, part: Part, a: Net, b: Net, base: Pick<Load, 'component' | 'definition' | 'subjects'>, loads: Load[]): void {
  const { component, definition, kind } = part;
  const [va, vb] = [facts.volts(a), facts.volts(b)];
  const subjects = [ofPart(part), ofNet(a), ofNet(b)];
  if (va !== undefined && vb !== undefined) {
    const across = Math.abs(va - vb);
    if (kind === 'capacitor' && across > 0) loads.push({ ...base, properties: ['working_voltage'], value: across, unit: 'V', what: `${volts(across)} across it`, calculated: false, subjects, wanted: 'working voltage' });
    if (kind === 'resistor' && across > 0) {
      loads.push({ ...base, properties: ['working_voltage'], value: across, unit: 'V', what: `${volts(across)} across it`, calculated: false, subjects, wanted: '' });
      const ohms = parseQuantity(component.value, 'Ω');
      if (ohms) loads.push({ ...base, properties: ['power_dissipation'], value: across ** 2 / ohms, unit: 'W', what: `${formatQuantity(across ** 2 / ohms, 'W')} to get rid of, from ${volts(across)} across ${component.value}`, calculated: true, subjects, wanted: 'power rating' });
    }
    if (kind === 'diode' || kind === 'led') {
      const way = polarity(part);
      const [high, low] = way ? [facts.volts(facts.netOf(component.id, way.high)), facts.volts(facts.netOf(component.id, way.low))] : [];
      if (high !== undefined && low !== undefined && low > high) loads.push({ ...base, properties: ['reverse_voltage'], value: low - high, unit: 'V', what: `${volts(low - high)} across it in reverse`, calculated: false, subjects, wanted: 'reverse voltage limit' });
    }
  }
  if (kind !== 'led') return;
  // One resistor in series, between stated voltages: the most current that can flow is set by Ohm's law.
  for (const [near, far] of [[va, b], [vb, a]] as const) {
    if (near === undefined || facts.volts(far) !== undefined) continue;
    const others = facts.pinsOf(far).filter((p) => p.component !== component);
    const [resistor] = others;
    if (others.length !== 1 || resistor!.kind !== 'resistor') continue;
    const end = facts.volts(across(facts, resistor!, far));
    const ohms = parseQuantity(resistor!.component.value, 'Ω');
    if (end === undefined || !ohms) continue;
    const drop = Math.min(...definition.characteristics?.filter((c) => c.property === 'forward_voltage').flatMap((c) => c.typ ?? c.min ?? []) ?? []);
    const known = Number.isFinite(drop);
    const amps = Math.max(0, Math.abs(end - near) - (known ? drop : 0)) / ohms;
    if (known) loads.push({ ...base, properties: ['forward_current'], value: amps, unit: 'A', what: `about ${formatQuantity(amps, 'A')} through it, from ${volts(Math.abs(end - near))} and ${resistor!.component.reference}`, calculated: true, subjects: [ofPart(part), ofPart(resistor!)], wanted: 'forward current limit' });
  }
}

function currents(facts: Facts, { component, definition, kind }: Part, base: Pick<Load, 'component' | 'definition' | 'subjects'>, loads: Load[]): void {
  let most: { net: Net; amps: number; out: boolean } | null = null;
  for (const pin of definition.pins) {
    const net = facts.netOf(component.id, pin.id);
    const out = pin.type === 'power_out' && kind !== 'connector';
    const carries = out || ['connector', 'inductor', 'protection', 'switch'].includes(kind);
    // A ground pin on a connector carries the current too, but each net states its own.
    if (net?.maxCurrent && carries && (!most || net.maxCurrent > most.amps)) most = { net, amps: net.maxCurrent, out };
  }
  if (most) loads.push({ ...base, properties: most.out ? ['output_current', 'rated_current'] : ['rated_current'], value: most.amps, unit: 'A', what: `${formatQuantity(most.amps, 'A')} expected on ${most.net.name}`, calculated: false, subjects: [...base.subjects, ofNet(most.net)], wanted: 'current rating' });
}

const outside = (value: number, c: Characteristic) => {
  // A hair of slack, so 5 V is not above 5 V after a subtraction.
  const slack = Math.max(Math.abs(value), 1e-12) * 1e-9;
  return (c.max !== undefined && value > c.max + slack) || (c.min !== undefined && value < c.min - slack);
};
const figuresFor = (load: Load, limits: readonly Limit[]) =>
  (load.definition.characteristics ?? []).filter(
    (c) => load.properties.includes(c.property) && limits.includes(c.limit) && c.unit === load.unit && (c.min !== undefined || c.max !== undefined) && (c.packageId === undefined || c.packageId === (load.component.packageId ?? load.definition.packages?.[0]?.id)),
  );
const GUESSED: readonly Trust[] = ['estimated', 'unknown'];

const kept = new WeakMap<ProjectDocument, Load[]>();
const loads = (doc: ProjectDocument): Load[] => {
  const known = Object.isFrozen(doc) ? kept.get(doc) : undefined;
  if (known) return known;
  const made = loadsOf(doc);
  if (Object.isFrozen(doc)) kept.set(doc, made);
  return made;
};

function exceeded(load: Load, limits: readonly Limit[], words: string): Hit[] {
  const over = figuresFor(load, limits).filter((c) => outside(load.value, c));
  // A part can have several figures for different conditions. The most generous one that is still passed says the most.
  const c = over.sort((a, b) => Math.abs(b.max ?? b.min!) - Math.abs(a.max ?? a.min!))[0];
  if (!c) return [];
  const above = c.max !== undefined && load.value > c.max;
  const limit = formatQuantity(above ? c.max! : c.min!, c.unit);
  const trust = trustOf(c.provenance);
  const source = [c.provenance.document, c.provenance.location].filter(Boolean).join(', ');
  return [
    {
      message: `${load.component.reference} has ${load.what}. That is ${above ? 'above' : 'below'} its ${words}, ${limit} (${characteristicName(c).toLowerCase()}${c.conditions ? `, ${c.conditions.charAt(0).toLowerCase()}${c.conditions.slice(1)}` : ''}). ${TRUST_WORDS[trust].short}${source ? `: ${source}` : ''}.`,
      subjects: load.subjects,
      // A figure nobody can vouch for, or a current that leaves out how the LED behaves, does not prove anything.
      ...((GUESSED.includes(trust) || (load.calculated && load.unit === 'A')) && { assessment: 'heuristic' as const }),
    },
  ];
}

const RECOMMENDED = ['recommended', 'nominal'] as const;

export const RATING_RULES: readonly ProjectRule[] = [
  {
    id: 'over-absolute-maximum',
    title: 'Beyond a part’s absolute maximum',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    locked: true,
    explanation: 'Compares stated voltages and currents, and the power that follows from them by Ohm’s law, with the absolute maximum ratings on record. It is only as good as those figures and the voltages you entered.',
    why: 'An absolute maximum marks where damage can begin. A part taken past it can fail at once, or weeks later.',
    remedy: 'Lower the voltage or current, or choose a part with a higher rating.',
    check: (doc) => loads(doc).flatMap((load) => exceeded(load, ['absolute_maximum'], 'absolute maximum')),
  },
  {
    id: 'outside-recommended',
    title: 'Outside a part’s recommended range',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Compares the same figures with the recommended and rated values on record. Something already past an absolute maximum is reported there instead.',
    why: 'The maker does not promise the part works properly out here. It can run hot, wear out early or behave oddly.',
    remedy: 'Bring it inside the recommended range, or choose a part that suits.',
    check: (doc) => loads(doc).flatMap((load) => (exceeded(load, ['absolute_maximum'], '').length ? [] : exceeded(load, RECOMMENDED, 'recommended limit'))),
  },
  {
    id: 'rating-not-available',
    title: 'Rating not on record',
    domain: 'erc',
    severity: 'info',
    assessment: 'unverified',
    explanation: 'Lists parts whose voltage, power or current is known here, but whose limit is not on record. Generic parts have none.',
    why: 'The part may be fine or may be overloaded. Nothing here can tell.',
    remedy: 'Choose the exact part in the Component Library, or enter the figure from its datasheet there.',
    check: (doc) => {
      const missing = loads(doc).filter((load) => load.wanted && !figuresFor(load, ['absolute_maximum', ...RECOMMENDED]).length);
      return [...Map.groupBy(missing, (load) => `${load.definition.id}/${load.wanted}`).values()].map((group): Hit => {
        const [first] = group;
        const names = [...new Set(group.map((load) => load.component.reference))];
        return { message: `No ${first!.wanted} on record for ${first!.definition.name}, so ${list(names)} could not be checked. ${names.length === 1 ? `It has ${first!.what}.` : ''}`.trim(), subjects: group.flatMap((load) => load.subjects.slice(0, 1)) };
      });
    },
  },
];
