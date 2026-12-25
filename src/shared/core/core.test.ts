import { describe, expect, it } from 'vitest';
import { newId } from './id';
import { check, int, list, object, oneOf, optional, record, str } from './schema';
import { formatLength, fromNm, mm, toNm } from './units';

describe('newId', () => {
  it('is route-safe and unique', () => {
    const ids = Array.from({ length: 2000 }, () => newId('prj'));
    expect(new Set(ids).size).toBe(2000);
    expect(ids.every((id) => /^prj[a-z0-9]{16}$/.test(id))).toBe(true);
  });
});

describe('units', () => {
  it('keeps lengths exact', () => {
    expect(mm(0.1) + mm(0.2)).toBe(mm(0.3));
    expect(toNm(1000, 'mil')).toBe(mm(25.4));
    expect(fromNm(mm(1.6), 'mm')).toBe(1.6);
  });
  it('formats for display', () => {
    expect(formatLength(mm(0.25), 'mm')).toBe('0.25 mm');
    expect(formatLength(mm(0.254), 'mil')).toBe('10 mil');
  });
});

describe('schema', () => {
  const part = object({ name: str, pins: list(int), kind: optional(oneOf('a', 'b')), extra: record(str) });

  it('accepts valid data and drops unknown keys', () => {
    expect(check(part, { name: 'R1', pins: [1, 2], extra: { x: 'y' }, junk: 1 })).toEqual({
      ok: true,
      value: { name: 'R1', pins: [1, 2], extra: { x: 'y' } },
    });
  });
  it('names the path of every problem', () => {
    expect(check(part, { pins: [1, 'two'], kind: 'c', extra: {} })).toEqual({
      ok: false,
      error: ['name: expected text', 'pins[1]: expected a whole number', 'kind: expected one of a, b'],
    });
  });
  it('is not confused by hostile keys', () => {
    const result = check(part, JSON.parse('{"name":"x","pins":[],"extra":{"__proto__":"bad"}}'));
    expect(result).toEqual({ ok: true, value: { name: 'x', pins: [], extra: {} } });
  });
});
