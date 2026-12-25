/**
 * Every stored length is an integer number of nanometres, the same base unit
 * KiCad's board editor uses internally. Integers keep geometry exact: 0.1 mm + 0.2 mm is
 * 300000 nm, never 0.30000000000000004 mm.
 */
export type Nanometres = number;
export type LengthUnit = 'mm' | 'mil';

const NM_PER: Record<LengthUnit, number> = { mm: 1_000_000, mil: 25_400 };

export const toNm = (value: number, unit: LengthUnit): Nanometres => Math.round(value * NM_PER[unit]);
export const fromNm = (nm: Nanometres, unit: LengthUnit): number => nm / NM_PER[unit];
export const mm = (value: number): Nanometres => toNm(value, 'mm');

/** Rounded for display only. Never feed this back into stored geometry. */
export function formatLength(nm: Nanometres, unit: LengthUnit): string {
  return `${Number(fromNm(nm, unit).toFixed(unit === 'mm' ? 3 : 1))} ${unit}`;
}
