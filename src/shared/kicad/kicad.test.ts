import { describe, expect, it } from 'vitest';
import { readKicadFile } from './interop';
import { Atom, parseSExpr, writeSExpr } from './sexpr';

const BOARD = `(kicad_pcb
  (version 20241229)
  (generator "pcbnew")
  (net 1 "+5V")
  (segment (start 10.5 20) (end 12 20) (width 0.25) (layer "F.Cu") (net 1))
  (gr_text "say \\"hi\\"\\nthere \\\\ µ" (at 0 0))
)`;

describe('S-expressions', () => {
  it('keep words, numbers and quoted text distinct', () => {
    const parsed = parseSExpr('(a "b" -1.50 ("" c))');
    expect(parsed).toEqual({ ok: true, value: [new Atom('a'), 'b', new Atom('-1.50'), ['', new Atom('c')]] });
  });
  it('round-trip without changing meaning', () => {
    const first = parseSExpr(BOARD);
    if (!first.ok) throw new Error(first.error);
    expect(parseSExpr(writeSExpr(first.value))).toEqual(first);
    expect(writeSExpr(first.value)).toContain('(start 10.5 20)');
  });
  it('reject broken files', () => {
    for (const text of ['', 'hello', '(a', '(a))', '(a "b)', '"a"', '('.repeat(5000)]) {
      expect(parseSExpr(text).ok).toBe(false);
    }
  });
});

describe('KiCad files', () => {
  it('are recognised with their version', () => {
    const file = readKicadFile(BOARD);
    expect(file.ok && [file.value.kind, file.value.version]).toEqual(['board', 20241229]);
    const old = readKicadFile('(footprint "R_0805")');
    expect(old.ok && [old.value.kind, old.value.version]).toEqual(['footprint', null]);
  });
  it('are not confused with other S-expressions', () => {
    expect(readKicadFile('(constructor 1)').ok).toBe(false);
    expect(readKicadFile('(export (version D))').ok).toBe(false);
  });
});
