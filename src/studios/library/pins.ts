import type { Pin } from '@/shared/components/model';

const WORDS: Record<string, Pick<Pin, 'type' | 'role'>> = {
  in: { type: 'input' }, input: { type: 'input' }, i: { type: 'input' },
  out: { type: 'output' }, output: { type: 'output' }, o: { type: 'output' },
  io: { type: 'bidirectional' }, 'i/o': { type: 'bidirectional' }, bidirectional: { type: 'bidirectional' },
  power: { type: 'power_in', role: 'power' }, supply: { type: 'power_in', role: 'power' }, p: { type: 'power_in', role: 'power' },
  ground: { type: 'power_in', role: 'ground' }, gnd: { type: 'power_in', role: 'ground' }, g: { type: 'power_in', role: 'ground' },
  passive: { type: 'passive' }, nc: { type: 'no_connect' }, 'open drain': { type: 'open_drain' }, 'open collector': { type: 'open_collector' },
};

/** The number is the pin's; the id is ours and never changes, even if the number is corrected later. */
export function newPinId(number: string, taken: readonly Pin[]): string {
  const base = `p${number.replace(/[^A-Za-z0-9]/g, '') || 'x'}`;
  let id = base;
  for (let n = 2; taken.some((p) => p.id === id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * Reads a list such as "1, VCC, power". A type is taken only when it is
 * written: guessing one from a name is how a wrong pinout starts.
 */
export function parsePins(text: string, existing: readonly Pin[]): { pins: Pin[]; problems: string[] } {
  const pins: Pin[] = [];
  const problems: string[] = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    const parts = (/[,;\t]/.test(line) ? line.split(/[,;\t]/) : line.trim().split(/\s+/)).map((s) => s.trim());
    const [number, name = '', ...rest] = parts;
    const word = rest.join(' ').toLowerCase().trim();
    const known = word ? (Object.hasOwn(WORDS, word) ? WORDS[word] : undefined) : ({ type: 'unspecified' } as const);
    if (!number) problems.push(`Line ${i + 1} has no pin number.`);
    else if (!known) problems.push(`Line ${i + 1}: "${word}" is not a pin type. Use in, out, io, power, ground, passive, nc, open drain or open collector.`);
    else if ([...existing, ...pins].some((p) => p.number === number)) problems.push(`Line ${i + 1}: pin ${number} is already there.`);
    else pins.push({ id: newPinId(number, [...existing, ...pins]), number, name, required: known.type !== 'no_connect', ...known });
  });
  return { pins, problems };
}

/** Fields left empty are absent, never stored as blanks. */
export function clean<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0))) as T;
}
