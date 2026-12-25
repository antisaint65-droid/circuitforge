import { err, ok, type Result } from '../core/result';

/**
 * KiCad files are S-expressions. A bare word and a quoted string mean
 * different things to KiCad, so the tree keeps them apart: a string is a
 * quoted value, and an Atom is a bare word or number, kept as written.
 */
export class Atom {
  constructor(readonly text: string) {}
}
export type SExpr = Atom | string | SExpr[];

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' };
const MAX_DEPTH = 500;

export function parseSExpr(source: string): Result<SExpr[]> {
  const stack: SExpr[][] = [];
  let root: SExpr[] | null = null;
  let i = 0;
  while (i < source.length) {
    const char = source[i]!;
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (root) return err(`Unexpected text after the end, at character ${i}`);
    if (char === '(') {
      if (stack.length >= MAX_DEPTH) return err('The file is nested too deeply');
      stack.push([]);
      i++;
      continue;
    }
    const parent = stack.at(-1);
    if (!parent) return err('A KiCad file starts with "("');
    if (char === ')') {
      const done = stack.pop()!;
      const outer = stack.at(-1);
      if (outer) outer.push(done);
      else root = done;
      i++;
    } else if (char === '"') {
      let text = '';
      i++;
      while (i < source.length && source[i] !== '"') {
        if (source[i] === '\\') {
          i++;
          const escaped = source[i] ?? '';
          text += ESCAPES[escaped] ?? escaped;
        } else {
          text += source[i];
        }
        i++;
      }
      if (i >= source.length) return err('A quoted string is never closed');
      parent.push(text);
      i++;
    } else {
      const start = i;
      while (i < source.length && !/[\s()"]/.test(source[i]!)) i++;
      parent.push(new Atom(source.slice(start, i)));
    }
  }
  return root ? ok(root) : err('The file ends before its last bracket is closed');
}

const quote = (text: string) =>
  `"${text.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;

export function writeSExpr(expr: SExpr): string {
  if (expr instanceof Atom) return expr.text;
  if (typeof expr === 'string') return quote(expr);
  return `(${expr.map(writeSExpr).join(' ')})`;
}
