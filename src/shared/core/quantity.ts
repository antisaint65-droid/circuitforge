/** Reading and writing figures the way engineers do: 4k7, 100n, 3.3 V, 10 MΩ. */

const PREFIXES: Record<string, number> = { p: -12, n: -9, u: -6, µ: -6, μ: -6, m: -3, k: 3, K: 3, M: 6, G: 9 };
const UNIT_WORDS: Record<string, string> = { ohm: 'Ω', ohms: 'Ω', 'Ω': 'Ω', R: 'Ω', r: 'Ω', degc: '°C', c: '°C', '℃': '°C', v: 'V', a: 'A', w: 'W', hz: 'Hz' };

const sameUnit = (typed: string, unit: string) => typed === '' || typed === unit || (UNIT_WORDS[typed] ?? UNIT_WORDS[typed.toLowerCase()]) === unit;

/** Null when the text is not a figure in `unit`. A different unit is refused, never converted by guesswork. */
export function parseQuantity(text: string, unit: string): number | null {
  const clean = text.trim().replace(/\u2212/g, '-').replace(/\s+/g, '');
  // 4k7 and 2R2: the letter stands where the decimal point would.
  const infix = /^([+-]?\d+)([pnuµμmkKMGRr])(\d+)$/.exec(clean);
  if (infix) {
    const [, whole, letter, fraction] = infix;
    const isPoint = letter === 'R' || letter === 'r';
    if (isPoint && unit !== 'Ω') return null;
    return Number(`${whole}.${fraction}e${isPoint ? 0 : PREFIXES[letter!]}`);
  }
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:e([+-]?\d+))?(.*)$/i.exec(clean);
  if (!match) return null;
  const [, digits, exponent = '0', rest] = match;
  // Built as text, so 100 n is exactly 1e-7 and not 1.0000000000000001e-7.
  const scaled = (power: number) => Number(`${digits}e${Number(exponent) + power}`);
  if (sameUnit(rest!, unit)) return scaled(0);
  const prefix = PREFIXES[rest![0]!];
  // Prefixes make no sense on temperatures, percentages and plain counts.
  if (prefix === undefined || !takesPrefix(unit) || !sameUnit(rest!.slice(1), unit)) return null;
  return scaled(prefix);
}

const takesPrefix = (unit: string) => unit !== '' && !/[°%]/.test(unit);

/** `like` picks the prefix, so both ends of a range read in one unit: -0.5 V to 7 V. */
export function formatQuantity(value: number, unit: string, like = value): string {
  const join = (figure: string, prefix = '') => (unit === '%' ? `${figure}%` : [figure, `${prefix}${unit}`].filter(Boolean).join(' '));
  if (value === 0 || !takesPrefix(unit)) return join(String(Number(value.toPrecision(6))));
  const steps: [number, string][] = [[9, 'G'], [6, 'M'], [3, 'k'], [0, ''], [-3, 'm'], [-6, 'µ'], [-9, 'n'], [-12, 'p']];
  const size = Math.abs(like) * (1 + 1e-9);
  const [power, prefix] = steps.find(([p]) => size >= 10 ** p) ?? steps.at(-1)!;
  return join(String(Number((value / 10 ** power).toPrecision(6))), prefix);
}
