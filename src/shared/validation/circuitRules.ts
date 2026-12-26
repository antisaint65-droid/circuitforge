import type { Net } from '../connectivity/model';
import { formatQuantity } from '../core/quantity';
import { markedOpen } from '../schematic/graph';
import { across, type Facts, factsOf, isGroundName, isSupplyName, type Joined, pinName, supplyRole } from './facts';
import type { Hit, ProjectRule, Subject } from './model';

/**
 * Checks of the circuit, from its nets and pins. Some follow from what is
 * stated. Others are usual practice, and say so. None works out how the
 * circuit behaves: that needs a simulation.
 */

const ofNet = (n: Net): Subject => ({ kind: 'net', id: n.id, label: n.name });
const ofPart = ({ component }: Pick<Joined, 'component'>): Subject => ({ kind: 'component', id: component.id, label: component.reference });
const list = (names: readonly string[], most = 6): string => {
  const shown = names.slice(0, most);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
};
const volts = (v: number) => formatQuantity(v, 'V');
const drives = ({ pin }: Joined) => pin.type === 'output' || pin.type === 'tri_state' || pin.type === 'bidirectional';
const fitted = (p: Pick<Joined, 'component'>) => !p.component.doNotPopulate;

/** The one voltage a part's supply pins are given, or undefined when that is not stated or not a single figure. */
export function supplyOf(facts: Facts, part: { component: Joined['component']; definition: Joined['definition'] }): { volts: number; net: Net; ground: number; stated: boolean } | undefined {
  const [power, ground]: { net: Net; v: number }[][] = [[], []];
  let stated = true;
  for (const pin of part.definition.pins) {
    const role = supplyRole(pin);
    if (!role || pin.type === 'power_out') continue;
    const net = facts.netOf(part.component.id, pin.id);
    const v = facts.volts(net);
    if (!net) continue;
    if (v === undefined) {
      if (role.role === 'power') return undefined;
      continue;
    }
    stated &&= role.stated;
    (role.role === 'power' ? power : ground)!.push({ net, v });
  }
  const [first] = power!;
  if (!first || power!.some((p) => p.v !== first.v) || ground!.some((g) => g.v !== ground![0]!.v)) return undefined;
  return { volts: first.v - (ground![0]?.v ?? 0), net: first.net, ground: ground![0]?.v ?? 0, stated };
}

/** The voltage at a net, or beyond one resistor that is all else it reaches. No current flows into an open or reversed part, so the two are then the same. */
function voltsThroughResistor(facts: Facts, net: Net, from: Joined['component']): { v: number; through?: Joined } | undefined {
  const own = facts.volts(net);
  if (own !== undefined) return { v: own };
  const others = facts.pinsOf(net).filter((p) => p.component !== from);
  const [only] = others;
  if (others.length !== 1 || only!.kind !== 'resistor') return undefined;
  const v = facts.volts(across(facts, only!, net));
  return v === undefined ? undefined : { v, through: only! };
}

/** Which of a two-pin part's pins should be at the higher voltage, when its pins say so. */
export function polarity(part: Pick<Joined, 'definition' | 'kind'>): { high: string; low: string } | null {
  const { pins } = part.definition;
  if (pins.length !== 2) return null;
  const find = (names: RegExp) => pins.find((p) => names.test(p.name.trim()))?.id;
  if (part.kind === 'led' || part.kind === 'diode') {
    const [high, low] = [find(/^(A|\+|ANODE)$/i), find(/^(K|C|-|CATHODE)$/i)];
    return high && low ? { high, low } : null;
  }
  if (part.kind === 'capacitor') {
    const [high, low] = [find(/^(\+|P|POS|POSITIVE|PLUS)$/i), find(/^(-|−|N|NEG|NEGATIVE|MINUS)$/i)];
    return high && low ? { high, low } : null;
  }
  return null;
}

/** What an LED meets on one side: something that limits its current, something that does not, or something this cannot judge. */
function ledSide(facts: Facts, net: Net, from: Joined, seen = new Set<string>()): 'limited' | 'hard' | 'unknown' {
  if (seen.has(net.id)) return 'unknown';
  seen.add(net.id);
  if (net.kind === 'power' || net.kind === 'ground' || facts.volts(net) !== undefined) return 'hard';
  const others = facts.pinsOf(net).filter((p) => p.component !== from.component && fitted(p));
  if (!others.length) return 'unknown';
  let result: 'hard' | 'unknown' = 'hard';
  for (const p of others) {
    if (p.kind === 'resistor') return 'limited';
    if (p.kind === 'led' || p.kind === 'diode') {
      const next = across(facts, p, net);
      const beyond = next ? ledSide(facts, next, p, seen) : 'unknown';
      if (beyond === 'limited') return 'limited';
      if (beyond === 'unknown') result = 'unknown';
    } else if (!(p.kind === 'ic' && p.pin.type === 'output')) result = 'unknown';
  }
  return result;
}

const BUS = /(^|[^A-Z])(SDA|SCL)([^A-Z]|$)/i;

export const CIRCUIT_RULES: readonly ProjectRule[] = [
  {
    id: 'supply-pin-open',
    title: 'Supply pin not connected',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Looks for power and ground pins that reach no other pin, going by the pin’s role or type. A pin marked no-connect is left out.',
    why: 'Without power or ground a chip does not work, and it can draw current through its signal pins instead and be damaged.',
    remedy: 'Connect the pin to its supply or ground. If the datasheet says it may stay open, mark it no-connect.',
    check: (doc) => {
      const facts = factsOf(doc);
      const open = markedOpen(doc);
      return facts.parts.filter((p) => fitted(p) && p.kind !== 'connector').flatMap((part) => {
        const lost = part.definition.pins.filter((pin) => {
          const role = supplyRole(pin);
          if (!role || pin.type === 'power_out' || pin.type === 'no_connect' || !pin.required || open.has(`${part.component.id}/${pin.id}`)) return false;
          return (facts.netOf(part.component.id, pin.id)?.pins.length ?? 0) < 2;
        });
        return lost.map((pin): Hit => ({ message: `${pinName({ ...part, pin })} is a ${supplyRole(pin)!.role} pin and is not connected.`, subjects: [ofPart(part)] }));
      });
    },
  },
  {
    id: 'undriven-input',
    title: 'Input with nothing driving it',
    domain: 'erc',
    severity: 'warning',
    assessment: 'definite',
    explanation: 'Looks for nets that join only inputs, going by pin types. Any resistor, connector or pin of an unknown type counts as something that may drive it.',
    why: 'A floating input picks up noise. It can switch at random and make a chip draw extra current.',
    remedy: 'Connect something that drives it, or tie it high or low.',
    check: (doc) => {
      const facts = factsOf(doc);
      return doc.connectivity.nets.flatMap((net) => {
        const pins = facts.pinsOf(net);
        const loose = pins.every((p) => p.pin.type === 'input' && ['ic', 'transistor', 'other'].includes(p.kind));
        // Two legs of one input, joined as the maker asks.
        const oneInput = new Set(pins.map((p) => `${p.component.id}/${p.pin.name}`)).size === 1;
        return pins.length > 1 && loose && !oneInput && net.kind !== 'power' && net.kind !== 'ground' && net.nominalVoltage === undefined
          ? [{ message: `${net.name} joins only inputs: ${list(pins.map(pinName))}.`, subjects: [ofNet(net), ...pins.map(ofPart)] }]
          : [];
      });
    },
  },
  {
    id: 'voltage-outside-domain',
    title: 'Voltage does not suit its domain',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Compares each net’s stated voltage with the limits stated for its voltage domain. It does not calculate real voltages.',
    why: 'Parts in a domain are chosen for its voltage. A net outside it can damage them.',
    remedy: 'Correct the voltage, the domain’s limits, or which domain the net is in.',
    check: (doc) => {
      const domains = new Map(doc.connectivity.domains.map((d) => [d.id, d]));
      return doc.connectivity.nets.flatMap((net) => {
        const domain = net.domainId === undefined ? undefined : domains.get(net.domainId);
        const v = net.nominalVoltage;
        if (!domain || v === undefined) return [];
        if (domain.voltageRange && (v < domain.voltageRange.min || v > domain.voltageRange.max)) return [{ message: `${net.name} is ${volts(v)}, and ${domain.name} allows ${volts(domain.voltageRange.min)} to ${volts(domain.voltageRange.max)}.`, subjects: [ofNet(net)] }];
        return net.kind === 'power' && domain.nominalVoltage !== undefined && !domain.voltageRange && v !== domain.nominalVoltage ? [{ message: `${net.name} is ${volts(v)}, and the supply of ${domain.name} is ${volts(domain.nominalVoltage)}.`, subjects: [ofNet(net)] }] : [];
      });
    },
  },
  {
    id: 'isolation-bridged',
    title: 'Part joins isolated domains',
    domain: 'erc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Looks for parts with pins in two domains when either is marked isolated. Optocouplers, transformers and other isolators are meant to do this and are reported too.',
    why: 'One ordinary part across the barrier undoes it. On mains equipment that can put a dangerous voltage where people touch.',
    remedy: 'Check that the part is rated as isolation for this voltage, or move the connection to one side.',
    check: (doc) => {
      const domains = new Map(doc.connectivity.domains.map((d) => [d.id, d]));
      if (domains.size < 2) return [];
      const facts = factsOf(doc);
      return facts.parts.flatMap((part) => {
        const found = new Map(part.definition.pins.flatMap((p) => {
          const id = facts.netOf(part.component.id, p.id)?.domainId;
          const domain = id === undefined ? undefined : domains.get(id);
          return domain ? [[domain.id, domain] as const] : [];
        }));
        return found.size > 1 && [...found.values()].some((d) => d.isolated) ? [{ message: `${part.component.reference} connects ${list([...found.values()].map((d) => d.name))}, which are meant to be isolated.`, subjects: [ofPart(part)] }] : [];
      });
    },
  },
  {
    id: 'logic-level-mismatch',
    title: 'Different logic voltages',
    domain: 'erc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Compares the stated supply voltages of chips that share a signal. A pin with a stated voltage range is taken at its word. It does not know which pins tolerate more, or a divider or level shifter that is drawn as something else.',
    why: 'A signal above a chip’s supply can damage it. One well below it may not be read as high.',
    remedy: 'Add a level shifter, or confirm in the datasheet that the pin accepts this voltage.',
    check: (doc) => {
      const facts = factsOf(doc);
      const supplies = new Map(facts.parts.filter((p) => p.kind === 'ic').map((p) => [p.component.id, supplyOf(facts, p)?.volts]));
      return doc.connectivity.nets.flatMap((net): Hit[] => {
        if (net.kind === 'power' || net.kind === 'ground') return [];
        const chips = facts.pinsOf(net).flatMap((p) => {
          const v = supplies.get(p.component.id);
          return v !== undefined && v > 0 && !supplyRole(p.pin) ? [{ ...p, v }] : [];
        });
        let worst: { from: (typeof chips)[number]; to: (typeof chips)[number]; high: boolean } | null = null;
        for (const from of chips.filter(drives)) {
          for (const to of chips) {
            if (to.component === from.component || !['input', 'bidirectional', 'tri_state'].includes(to.pin.type)) continue;
            const accepts = to.pin.voltageRange?.max;
            const high = accepts === undefined ? from.v > to.v + 0.5 : from.v > accepts;
            if (high && (!worst?.high || from.v - to.v > worst.from.v - worst.to.v)) worst = { from, to, high };
            else if (!worst && from.v < 0.7 * to.v) worst = { from, to, high };
          }
        }
        if (!worst) return [];
        const { from, to, high } = worst;
        return [{ message: `On ${net.name}, ${from.component.reference} runs on ${volts(from.v)} and drives ${to.component.reference}, which runs on ${volts(to.v)}. ${high ? 'That may be too high for it' : 'That may be too low to be read as high'}.`, subjects: [ofNet(net), ofPart(from), ofPart(to)] }];
      });
    },
  },
  {
    id: 'reversed-polarity',
    title: 'Part is the wrong way round',
    domain: 'erc',
    severity: 'error',
    assessment: 'definite',
    explanation: 'Uses stated voltages and pin names or roles. It covers supply pins, LEDs and capacitors with + and − pins, on nets with a stated voltage or one resistor away from one. Other diodes are left out, because many are meant to be reversed.',
    why: 'Reversed power destroys most chips, and a reversed electrolytic capacitor can burst. A reversed LED stays dark.',
    remedy: 'Swap the two connections, or correct the stated voltages.',
    check: (doc) => {
      const facts = factsOf(doc);
      return facts.parts.filter(fitted).flatMap((part): Hit[] => {
        const supply = supplyOf(facts, part);
        if (supply && supply.stated && supply.volts < 0 && part.definition.pins.some((p) => p.role === 'ground' && facts.netOf(part.component.id, p.id)))
          return [{ message: `${part.component.reference} has its supply reversed: ${volts(supply.volts + supply.ground)} on its power pin and ${volts(supply.ground)} on its ground pin.`, subjects: [ofPart(part), ofNet(supply.net)] }];
        if (part.kind !== 'led' && part.kind !== 'capacitor') return [];
        const ends = polarity(part);
        const nets = ends && [ends.high, ends.low].map((id) => facts.netOf(part.component.id, id));
        if (!nets?.[0] || !nets[1] || nets[0] === nets[1]) return [];
        const [high, low] = nets.map((n) => (part.kind === 'led' ? voltsThroughResistor(facts, n!, part.component) : facts.volts(n) === undefined ? undefined : { v: facts.volts(n)! }));
        if (!high || !low || high.v >= low.v) return [];
        return [{ message: `${part.component.reference} is the wrong way round: its ${part.kind === 'led' ? 'anode' : '+ pin'} is on the ${volts(high.v)} side and its ${part.kind === 'led' ? 'cathode' : '− pin'} on the ${volts(low.v)} side.`, subjects: [ofPart(part), ofNet(nets[0]), ofNet(nets[1])] }];
      });
    },
  },
  {
    id: 'led-without-resistor',
    title: 'LED with nothing limiting its current',
    domain: 'erc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Follows each side of an LED through other diodes, looking for a resistor. It reports only an LED that meets supplies, ground or plain outputs on both sides. An LED driver or a transistor counts as unknown and is not reported.',
    why: 'An LED does not limit its own current. Connected straight to a supply, it usually burns out, and it can overload the pin that drives it.',
    remedy: 'Put a resistor in series, or use a part made to drive LEDs.',
    check: (doc) => {
      const facts = factsOf(doc);
      return facts.parts.filter((p) => p.kind === 'led' && fitted(p) && p.definition.pins.length === 2).flatMap((part): Hit[] => {
        const nets = part.definition.pins.map((p) => facts.netOf(part.component.id, p.id));
        if (!nets[0] || !nets[1] || nets[0] === nets[1]) return [];
        const from = { ...part, pin: part.definition.pins[0]! };
        return nets.every((n) => ledSide(facts, n!, from) === 'hard') ? [{ message: `${part.component.reference} has no resistor between ${nets[0].name} and ${nets[1].name}.`, subjects: [ofPart(part), ofNet(nets[0]), ofNet(nets[1])] }] : [];
      });
    },
  },
  {
    id: 'missing-pull-up',
    title: 'Pull-up resistor may be missing',
    domain: 'erc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Looks for open-collector and open-drain outputs, and nets named SDA or SCL, with no resistor or other load that could pull them up. It cannot see pull-ups inside a chip or on another board.',
    why: 'These outputs can only pull a signal low. Without a pull-up it never goes properly high.',
    remedy: 'Add a resistor from the signal to its supply, unless a chip or module on it already has one.',
    check: (doc) => {
      const facts = factsOf(doc);
      return doc.connectivity.nets.flatMap((net): Hit[] => {
        const pins = facts.pinsOf(net).filter(fitted);
        // A single transistor is part of a circuit of its own, not a logic output.
        const open = pins.filter((p) => (p.pin.type === 'open_collector' || p.pin.type === 'open_drain') && p.kind !== 'transistor');
        const bus = BUS.test(net.name) && pins.some((p) => p.kind === 'ic');
        if (pins.length < 2 || net.kind === 'power' || net.kind === 'ground' || (!open.length && !bus) || pins.some((p) => p.pin.type === 'output')) return [];
        // A relay, LED or other load between the output and a supply does the pull-up's work.
        const pulled = pins.some((p) => {
          if (p.kind === 'ic' || p.kind === 'capacitor') return false;
          if (p.definition.pins.length !== 2) return p.kind !== 'connector';
          const far = across(facts, p, net);
          return far !== undefined && far.kind !== 'ground' && facts.volts(far) !== 0 && p.kind !== 'connector';
        });
        if (pulled) return [];
        const outside = pins.find((p) => p.kind === 'connector');
        return [
          {
            message: `${net.name} has no pull-up resistor${open[0] ? `, and ${pinName(open[0])} can only pull it low` : ''}.${outside ? ` It may be beyond ${outside.component.reference}.` : ''}`,
            subjects: [ofNet(net), ...pins.map(ofPart)],
            ...(outside && { severity: 'info' as const }),
          },
        ];
      });
    },
  },
  {
    id: 'missing-decoupling',
    title: 'No capacitor on a chip’s supply',
    domain: 'erc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Looks for supply nets that feed a chip and have no capacitor to ground at all. It does not judge how many are needed, their value, or whether they sit close to the chip.',
    why: 'Chips draw current in short bursts. Without a capacitor nearby the supply dips, and the chip can reset or misbehave.',
    remedy: 'Add the capacitor the datasheet asks for, often 100 nF, close to each supply pin.',
    check: (doc) => {
      const facts = factsOf(doc);
      const fed = new Map<Net, Joined[]>();
      for (const part of facts.parts) {
        if (part.kind !== 'ic' || !fitted(part)) continue;
        for (const pin of part.definition.pins) {
          const net = pin.type !== 'power_out' && supplyRole(pin)?.role === 'power' ? facts.netOf(part.component.id, pin.id) : undefined;
          // Imported parts call many pins power inputs. Only a net that is known to be a supply counts.
          if (net && (net.kind === 'power' || (net.kind !== 'ground' && (pin.role || isSupplyName(pin.name)))) && net.pins.length > 1) fed.set(net, [...(fed.get(net) ?? []), { ...part, pin }]);
        }
      }
      return [...fed].flatMap(([net, chips]): Hit[] => {
        const held = facts.pinsOf(net).some((p) => p.kind === 'capacitor' && fitted(p) && across(facts, p, net) !== net);
        const names = [...new Set(chips.map((c) => c.component.reference))];
        return held ? [] : [{ message: `${net.name} feeds ${list(names)} and has no capacitor on it.`, subjects: [ofNet(net), ...chips.filter((c, i) => chips.findIndex((x) => x.component === c.component) === i).map(ofPart)] }];
      });
    },
  },
  {
    id: 'suspicious-pin',
    title: 'Pin looks wrongly connected',
    domain: 'erc',
    severity: 'warning',
    assessment: 'heuristic',
    explanation: 'Goes by pin names: ground names on a power net, supply names on a ground net, two TX pins joined with no RX, and SDA joined to SCL. Names vary between makers.',
    why: 'Mixed-up supply pins can destroy a chip. Swapped data pins stop it communicating.',
    remedy: 'Compare the pin with its datasheet and correct the connection if it is wrong.',
    check: (doc) => {
      const facts = factsOf(doc);
      return doc.connectivity.nets.flatMap((net): Hit[] => {
        const pins = facts.pinsOf(net);
        const chips = pins.filter((p) => p.kind === 'ic');
        const v = facts.volts(net);
        const hits: Hit[] = [];
        // Stated roles have checks of their own.
        for (const p of pins) {
          if (p.pin.role) continue;
          if (isGroundName(p.pin.name) && (net.kind === 'power' || (v ?? 0) > 0)) hits.push({ message: `${pinName(p)} looks like a ground pin and is on ${net.name}.`, subjects: [ofPart(p), ofNet(net)] });
          else if (isSupplyName(p.pin.name) && net.kind === 'ground' && p.kind !== 'connector') hits.push({ message: `${pinName(p)} looks like a supply pin and is on ${net.name}, a ground net.`, subjects: [ofPart(p), ofNet(net)] });
        }
        const named = (word: RegExp) => chips.filter((p) => word.test(p.pin.name));
        const senders = named(/^U?S?A?R?T?\d*_?TXD?\d*$/i);
        const parts = new Set(senders.map((p) => p.component));
        if (parts.size > 1 && !chips.some((p) => /RX/i.test(p.pin.name))) hits.push({ message: `${list(senders.map(pinName))} are both transmit pins and are joined. One usually goes to the other’s receive pin.`, subjects: [ofNet(net), ...senders.map(ofPart)] });
        const [data, clock] = [named(/^(.*[^A-Z])?SDA\d*$/i), named(/^(.*[^A-Z])?SCL\d*$/i)];
        if (data[0] && clock[0] && data[0].component !== clock[0].component) hits.push({ message: `${pinName(data[0])} is a data pin and ${pinName(clock[0])} a clock pin, and they are joined.`, subjects: [ofNet(net), ofPart(data[0]), ofPart(clock[0])] });
        return hits;
      });
    },
  },
];

export { list, ofNet, ofPart, volts };
