import type { Point } from '../core/geometry';
import { mm } from '../core/units';
import { Atom, type SExpr } from './sexpr';

/** Helpers for walking a KiCad file, and for telling people what a conversion could not carry across. */

/** Stops the conversion of one item. The rest of the file carries on. */
export class ConversionError extends Error {}

export type NoteLevel = 'refused' | 'changed' | 'left_out';
export interface ConversionNote {
  level: NoteLevel;
  /** The symbol, footprint or file it is about. */
  item: string;
  message: string;
}
export type Notes = (level: NoteLevel, message: string) => void;

export const textOf = (e: SExpr | undefined): string | undefined => (e instanceof Atom ? e.text : typeof e === 'string' ? e : undefined);
export const tagOf = (e: SExpr): string | undefined => (Array.isArray(e) && e[0] instanceof Atom ? e[0].text : undefined);
export const childrenOf = (node: SExpr[]): SExpr[][] => node.filter((e): e is SExpr[] => Array.isArray(e));
export const all = (node: SExpr[], tag: string): SExpr[][] => childrenOf(node).filter((e) => tagOf(e) === tag);
export const one = (node: SExpr[], tag: string): SExpr[] | undefined => all(node, tag)[0];
export const value = (node: SExpr[], tag: string): string | undefined => textOf(one(node, tag)?.[1]);
/** KiCad writes a flag as a bare word, `(hide)`, or `(hide yes)`, depending on its version. */
export const flag = (node: SExpr[], name: string): boolean => {
  const found = one(node, name);
  return found ? (textOf(found[1]) ?? 'yes') === 'yes' : node.some((e, i) => i > 0 && e instanceof Atom && e.text === name);
};

export function numberOf(e: SExpr | undefined, what: string): number {
  const text = textOf(e);
  const number = text === undefined || text.trim() === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(number)) throw new ConversionError(`${what} is not a number`);
  return number;
}
/** Millimetres in the file to whole nanometres. */
export function lengthOf(e: SExpr | undefined, what: string): number {
  const number = numberOf(e, what);
  if (Math.abs(number) > 10_000) throw new ConversionError(`${what} is over 10 metres`);
  return mm(number) || 0; // Never -0.
}
export function pointOf(node: SExpr[] | undefined, what: string): Point {
  if (!node) throw new ConversionError(`${what} is missing`);
  return { x: lengthOf(node[1], what), y: lengthOf(node[2], what) };
}
export const sizeOf = (e: SExpr | undefined, what: string): number => {
  const size = lengthOf(e, what);
  if (size <= 0) throw new ConversionError(`${what} is not above zero`);
  return size;
};

/** Stroke width in either file generation. Zero means "the default pen", which is left unsaid. */
export function strokeOf(node: SExpr[]): { stroke?: number } {
  const width = one(one(node, 'stroke') ?? [], 'width') ?? one(node, 'width');
  const size = width ? lengthOf(width[1], 'A line width') : 0;
  return size > 0 ? { stroke: size } : {};
}
