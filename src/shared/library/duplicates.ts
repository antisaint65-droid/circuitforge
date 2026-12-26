import type { ComponentSummary } from './model';

export interface Duplicate {
  id: string;
  name: string;
  /** `same_number`: one maker, one part number. `alike`: same name, or same pinout in the same category. */
  kind: 'same_number' | 'alike';
  reason: string;
}

/** Makers write one number many ways: "LM-317T" and "lm317t". */
const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Finds parts that may already be in the library. Advice only: two entries for
 * one part is allowed. Indexed once, so a large import stays quick.
 */
export function duplicateFinder(library: readonly ComponentSummary[]): (part: ComponentSummary) => Duplicate[] {
  const by = (key: (part: ComponentSummary) => string) => {
    const groups = new Map<string, ComponentSummary[]>();
    for (const part of library) {
      const k = key(part);
      if (k) groups.set(k, [...(groups.get(k) ?? []), part]);
    }
    return groups;
  };
  const numbers = by((part) => squash(part.partNumber));
  const names = by((part) => squash(part.name));
  // Two- and three-pin parts share pinouts by the thousand, so that says nothing.
  const wiring = (part: ComponentSummary) => (part.pinCount > 3 ? `${part.categoryId}/${part.pinKey}` : '');
  const pinouts = by(wiring);

  return (part) => {
    const found = new Map<string, Duplicate>();
    const add = (other: ComponentSummary, kind: Duplicate['kind'], reason: string) => {
      if (other.id !== part.id && !found.has(other.id)) found.set(other.id, { id: other.id, name: other.name, kind, reason });
    };
    const maker = squash(part.manufacturer);
    for (const other of numbers.get(squash(part.partNumber)) ?? []) {
      const theirs = squash(other.manufacturer);
      if (maker === theirs) add(other, 'same_number', `Same part number${other.manufacturer ? ` from ${other.manufacturer}` : ''}.`);
      else if (!maker || !theirs) add(other, 'same_number', 'Same part number. One of them names no manufacturer.');
      else add(other, 'alike', `Same part number, but from ${other.manufacturer}.`);
    }
    for (const other of names.get(squash(part.name)) ?? []) add(other, 'alike', 'Same name.');
    // Different stated numbers are different products, however alike their pins.
    for (const other of pinouts.get(wiring(part)) ?? []) if (!part.partNumber || !other.partNumber) add(other, 'alike', 'Same pins, names and category.');
    return [...found.values()];
  };
}
