import type { ComponentDefinition, ComponentInstance, Pin } from '../components/model';
import type { Net } from '../connectivity/model';
import type { ProjectDocument } from '../project/model';

/** What the circuit rules look up. Everything here is read from the project; nothing is worked out about how it behaves. */

export type PartKind = 'resistor' | 'capacitor' | 'inductor' | 'led' | 'diode' | 'transistor' | 'connector' | 'crystal' | 'switch' | 'protection' | 'ic' | 'other';

const BY_CATEGORY: Record<string, PartKind> = {
  resistors: 'resistor', capacitors: 'capacitor', inductors: 'inductor', diodes: 'diode', leds: 'led', transistors: 'transistor', mosfets: 'transistor',
  regulators: 'ic', 'power-management': 'ic', microcontrollers: 'ic', sensors: 'ic', communication: 'ic', 'logic-timing': 'ic', audio: 'ic',
  connectors: 'connector', switches: 'switch', protection: 'protection', crystals: 'crystal',
};
const BY_PREFIX: Record<string, PartKind> = { R: 'resistor', C: 'capacitor', L: 'inductor', FB: 'inductor', D: 'diode', LED: 'led', Q: 'transistor', J: 'connector', P: 'connector', X: 'connector', CN: 'connector', CON: 'connector', Y: 'crystal', SW: 'switch', S: 'switch', F: 'protection', U: 'ic', IC: 'ic' };
/** What a part is, from its category or, failing that, its reference letters. Imported parts often have only the letters. */
export function kindOf(d: ComponentDefinition): PartKind {
  const kind = (d.categoryId && BY_CATEGORY[d.categoryId]) || (d.category === 'connector' ? 'connector' : BY_PREFIX[d.referencePrefix.toUpperCase()]) || (d.category === 'integrated_circuit' ? 'ic' : 'other');
  return kind === 'diode' && /\bled\b/i.test(`${d.name} ${d.description}`.replaceAll('_', ' ')) ? 'led' : kind;
}

const GROUND = /^(GND|GNDA|GNDD|GNDPWR|AGND|DGND|PGND|SGND|VSS|VSSA|VSS_?\d*|0V)$/i;
const SUPPLY = /^(VCC|VCCA|VCCIO|VCC_?\d*|VDD|VDDA|VDDIO|VDD_?\d*|VBAT|AVCC|AVDD|DVDD|V\+)$/i;
export const isGroundName = (name: string) => GROUND.test(name.trim());
export const isSupplyName = (name: string) => SUPPLY.test(name.trim());

/** `stated` is false when only the pin's name or type suggests it. */
export function supplyRole(pin: Pin): { role: 'power' | 'ground'; stated: boolean } | null {
  if (pin.role) return { role: pin.role, stated: true };
  if (pin.type !== 'power_in') return null;
  return { role: isGroundName(pin.name) ? 'ground' : 'power', stated: false };
}

export interface Joined {
  component: ComponentInstance;
  definition: ComponentDefinition;
  kind: PartKind;
  pin: Pin;
}
export interface Facts {
  parts: { component: ComponentInstance; definition: ComponentDefinition; kind: PartKind }[];
  netOf(componentId: string, pinId: string): Net | undefined;
  pinsOf(net: Net): Joined[];
  /** The voltage a person stated. A net stated to be ground counts as 0 V. */
  volts(net: Net | undefined): number | undefined;
}
export const pinName = ({ component, pin }: Pick<Joined, 'component' | 'pin'>) => `${component.reference} pin ${pin.number}${pin.name && pin.name !== pin.number ? ` (${pin.name})` : ''}`;

const known = new WeakMap<ProjectDocument, Facts>();
export function factsOf(doc: ProjectDocument): Facts {
  const cached = Object.isFrozen(doc) ? known.get(doc) : undefined;
  if (cached) return cached;
  const definitions = new Map(doc.definitions.map((d) => [d.id, { definition: d, kind: kindOf(d), pins: new Map(d.pins.map((p) => [p.id, p])) }]));
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const nets = new Map(doc.connectivity.nets.flatMap((n) => n.pins.map((p) => [`${p.componentId}/${p.pinId}`, n] as const)));
  const pins = new Map<string, Joined[]>();
  const facts: Facts = {
    parts: doc.components.flatMap((component) => {
      const d = definitions.get(component.definitionId);
      return d ? [{ component, definition: d.definition, kind: d.kind }] : [];
    }),
    netOf: (componentId, pinId) => nets.get(`${componentId}/${pinId}`),
    pinsOf(net) {
      let found = pins.get(net.id);
      if (!found) {
        found = net.pins.flatMap((ref) => {
          const component = components.get(ref.componentId);
          const d = component && definitions.get(component.definitionId);
          const pin = d?.pins.get(ref.pinId);
          return component && d && pin ? [{ component, definition: d.definition, kind: d.kind, pin }] : [];
        });
        pins.set(net.id, found);
      }
      return found;
    },
    volts: (net) => net?.nominalVoltage ?? (net?.kind === 'ground' ? 0 : undefined),
  };
  if (Object.isFrozen(doc)) known.set(doc, facts);
  return facts;
}

/** The net on the far side of a two-pin part. */
export function across(facts: Facts, part: Pick<Joined, 'component' | 'definition'>, from: Net): Net | undefined {
  if (part.definition.pins.length !== 2) return undefined;
  const nets = part.definition.pins.map((p) => facts.netOf(part.component.id, p.id));
  return nets[0] === from ? nets[1] : nets[1] === from ? nets[0] : undefined;
}
