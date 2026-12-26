import type { ComponentDefinition, ComponentInstance, PinType } from '../components/model';
import type { Net } from '../connectivity/model';
import { ImportStop, isGroundName, type ImportedSchematic, readable, type SchematicOptions } from './schematicImport';
import { parseSExpr } from './sexpr';
import { PIN_TYPES } from './symbolImport';
import { all, one, tagOf, value } from './tree';

/**
 * Reads a netlist as KiCad exports it: which parts there are, and which pins
 * are joined. It holds no drawing, so nothing is drawn.
 */
export interface NetlistData {
  components: { reference: string; value: string; footprint: string; part: string; fields: Record<string, string>; dnp: boolean }[];
  nets: { name: string; pins: { reference: string; pin: string; name: string; type: string }[] }[];
}

export function readNetlist(source: string): NetlistData {
  const parsed = parseSExpr(source);
  if (!parsed.ok || tagOf(parsed.value) !== 'export') throw new ImportStop('This is not a netlist in KiCad’s own format. In KiCad, export a netlist of the type KiCad.');
  const root = parsed.value;
  return {
    components: all(one(root, 'components') ?? [], 'comp').map((c) => {
      const source_ = one(c, 'libsource') ?? [];
      const fields: Record<string, string> = {};
      for (const p of all(c, 'property')) {
        const [name, text] = [value(p, 'name') ?? '', value(p, 'value')];
        if (name && text && !/^(Sheet|ki_|Sim\.|dnp$|exclude_from)/.test(name) && Object.keys(fields).length < 50) Object.defineProperty(fields, name, { value: text, enumerable: true, configurable: true, writable: true });
      }
      return {
        reference: value(c, 'ref') ?? '',
        value: value(c, 'value') ?? '',
        footprint: value(c, 'footprint') ?? '',
        part: [value(source_, 'lib'), value(source_, 'part')].filter(Boolean).join(':'),
        fields,
        dnp: all(c, 'property').some((p) => value(p, 'name') === 'dnp'),
      };
    }),
    nets: all(one(root, 'nets') ?? [], 'net').map((n) => ({
      name: value(n, 'name') ?? '',
      pins: all(n, 'node').map((p) => ({ reference: value(p, 'ref') ?? '', pin: value(p, 'pin') ?? '', name: value(p, 'pinfunction') ?? '', type: value(p, 'pintype') ?? '' })),
    })),
  };
}

const typeOf = (text: string): PinType => {
  // "power_in+no_connect" says the pin was marked as well.
  const plain = text.split('+')[0]!.trim();
  return Object.hasOwn(PIN_TYPES, plain) ? PIN_TYPES[plain]! : 'unspecified';
};

export function importNetlist(source: string, { newId, now, say, netClassId }: SchematicOptions): ImportedSchematic {
  const data = readNetlist(source);
  if (!data.components.length) throw new ImportStop('The netlist has no parts in it.');
  const definitions = new Map<string, ComponentDefinition>();
  const components: ComponentInstance[] = [];
  const byReference = new Map<string, ComponentInstance>();
  const footprintOf = new Map<string, string>();
  const doubled = data.components.find((c, i) => !c.reference || data.components.findIndex((o) => o.reference === c.reference) !== i);
  if (doubled) throw new ImportStop(doubled.reference ? `The netlist has two parts called ${doubled.reference}.` : 'The netlist has a part with no reference.');
  for (const c of data.components) {
    const key = c.part || `only ${c.reference}`;
    let definition = definitions.get(key);
    if (!definition) {
      definition = {
        id: newId('lib'),
        version: 1,
        name: c.part.split(':').at(-1) || c.value || c.reference,
        description: '',
        category: 'other',
        referencePrefix: c.reference.replace(/[^A-Za-z].*$/, '').slice(0, 4) || 'U',
        pins: [],
        source: 'kicad',
        specifications: [],
        provenance: { identity: { basis: 'third_party', document: 'KiCad netlist', enteredBy: 'KiCad import', enteredAt: now } },
      };
      definitions.set(key, definition);
    }
    const component: ComponentInstance = { id: newId('cmp'), definitionId: definition.id, reference: c.reference, value: c.value === '~' ? '' : c.value, parameters: c.fields, doNotPopulate: c.dnp };
    components.push(component);
    byReference.set(c.reference, component);
    if (c.footprint) footprintOf.set(component.id, c.footprint);
  }
  const byId = new Map([...definitions.values()].map((d) => [d.id, d]));
  const taken = new Set<string>();
  const seen = new Set<string>();
  const netByName = new Map<string, string>();
  const nets: Net[] = [];
  for (const n of data.nets) {
    const pins = n.pins.map((p) => {
      const component = byReference.get(p.reference);
      if (!component) throw new ImportStop(`Net ${n.name} names ${p.reference}, which the netlist does not list as a part.`);
      const key = `${component.id}/${p.pin}`;
      if (!p.pin || seen.has(key)) throw new ImportStop(p.pin ? `${p.reference} pin ${p.pin} is on two nets.` : `Net ${n.name} has a pin with no number.`);
      seen.add(key);
      const definition = byId.get(component.definitionId)!;
      const id = `p${p.pin}`;
      const type = typeOf(p.type);
      if (!definition.pins.some((x) => x.id === id)) definition.pins.push({ id, number: p.pin, name: p.name === p.pin ? '' : p.name, type, required: type !== 'no_connect' && type !== 'free' });
      return { componentId: component.id, pinId: id };
    });
    const auto = /^(Net-|unconnected-)\(/.test(n.name) || !n.name;
    if (pins.length < 2 && auto) continue;
    const id = newId('net');
    let shown = readable(n.name).replace(/^\/(?=[^/]*$)/, '') || 'Net';
    for (let i = 2, base = shown; taken.has(shown); i++) shown = `${base} (${i})`;
    taken.add(shown);
    netByName.set(n.name, id);
    // A netlist does not mark supplies. Only a net that carries a supply pin and is called ground is taken for one.
    const supplied = n.pins.some((p) => typeOf(p.type) === 'power_in' || typeOf(p.type) === 'power_out');
    nets.push({ id, name: shown, netClassId, pins, kind: supplied && isGroundName(shown) ? 'ground' : 'unspecified', ...(auto && { autoNamed: true }) });
  }
  for (const d of definitions.values()) d.pins.sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }));
  say('changed', 'Netlist', 'A netlist has no drawing. The parts and connections are in the project, and are listed as not drawn.');
  say('changed', 'Netlist', 'A netlist only lists pins that are on a net, so parts may have more pins than are shown here.');
  return { definitions: [...definitions.values()], symbols: [], components, nets, sheets: [{ id: 'root', name: 'Main', symbols: [], wires: [], labels: [] }], partByPath: new Map(), footprintOf, offBoard: new Set(), netByName };
}
