import type { ComponentDefinition } from '../components/model';
import { type Infer, object, oneOf, optional, str } from '../core/schema';

export const categorySchema = object({
  id: str,
  name: str,
  /** Set for a category inside another. */
  parentId: optional(str),
  /** Suggested reference letters: R, C, U. */
  prefix: str,
  source: oneOf('builtin', 'user', 'imported'),
});
export type Category = Infer<typeof categorySchema>;

type Broad = ComponentDefinition['category'];
const rows: [id: string, name: string, prefix: string, broad: Broad][] = [
  ['resistors', 'Resistors', 'R', 'passive'],
  ['capacitors', 'Capacitors', 'C', 'passive'],
  ['inductors', 'Inductors', 'L', 'passive'],
  ['diodes', 'Diodes', 'D', 'semiconductor'],
  ['leds', 'LEDs', 'D', 'semiconductor'],
  ['transistors', 'Transistors', 'Q', 'semiconductor'],
  ['mosfets', 'MOSFETs', 'Q', 'semiconductor'],
  ['regulators', 'Voltage regulators', 'U', 'power'],
  ['power-management', 'Power management ICs', 'U', 'power'],
  ['microcontrollers', 'Microcontrollers', 'U', 'integrated_circuit'],
  ['sensors', 'Sensors', 'U', 'integrated_circuit'],
  ['communication', 'Communication ICs', 'U', 'integrated_circuit'],
  ['logic-timing', 'Logic and timing ICs', 'U', 'integrated_circuit'],
  ['audio', 'Audio components', 'U', 'integrated_circuit'],
  ['connectors', 'Connectors', 'J', 'connector'],
  ['switches', 'Switches', 'SW', 'electromechanical'],
  ['protection', 'Protection devices', 'F', 'electromechanical'],
  ['crystals', 'Crystals and oscillators', 'Y', 'passive'],
];
export const BUILTIN_CATEGORIES: readonly Category[] = rows.map(([id, name, prefix]) => ({ id, name, prefix, source: 'builtin' }));
const BROAD = new Map(rows.map(([id, , , broad]) => [id, broad]));

/** The nearest built-in kind, following a custom category up to its parent. */
export function broadCategory(id: string | undefined, categories: readonly Category[]): Broad {
  const seen = new Set<string>();
  for (let at = id; at !== undefined && !seen.has(at); at = categories.find((c) => c.id === at)?.parentId) {
    seen.add(at);
    const broad = BROAD.get(at);
    if (broad) return broad;
  }
  return 'other';
}

/** The category and everything inside it. */
export function categoryFamily(id: string, categories: readonly Category[]): Set<string> {
  const family = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of categories) {
      if (c.parentId !== undefined && family.has(c.parentId) && !family.has(c.id)) {
        family.add(c.id);
        grew = true;
      }
    }
  }
  return family;
}
