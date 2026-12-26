import { describe, expect, it } from 'vitest';
import { BUILTIN_PARTS } from './builtin';
import { BUILTIN_CATEGORIES } from './categories';
import { duplicateFinder } from './duplicates';
import { type ComponentSummary, summarizeComponent } from './model';
import { type LibraryFilters, searchLibrary } from './search';

const parts = [...new Map(BUILTIN_PARTS.map((p) => [p.definition.id, summarizeComponent(p.definition, 0)])).values()];
const find = (query: string, filters: LibraryFilters = {}) => searchLibrary(parts, query, filters, BUILTIN_CATEGORIES).matches.map((p) => p.name);

describe('library search', () => {
  it('looks at numbers, names, makers, words, categories, tags and packages', () => {
    expect(find('ne555')).toEqual(['NE555']);
    expect(find('texas nand')).toEqual(['SN74HC00']);
    expect(find('oscillator')).toEqual(['NE555']);
    expect(find('connectors')).toEqual(['Power input, 2-pin']);
    expect(find('soic-14')).toEqual(['SN74HC00']);
    expect(find('')).toHaveLength(parts.length);
    expect(find('nand zebra')).toEqual([]);
  });
  it('finds a stated figure however it is typed', () => {
    expect(find('225mA')).toEqual(['NE555']);
    expect(find('16V')).toEqual(['NE555']);
    expect(find('150V')).toEqual(['CRCW0805 series']);
    expect(find('17V')).toEqual([]);
  });
  it('filters by one kind of limit, and never mixes them', () => {
    const volts = (limit: 'recommended' | 'absolute_maximum', atLeast: number) => searchLibrary(parts, '', { value: { property: 'supply_voltage', limit, atLeast } }, BUILTIN_CATEGORIES);
    expect(volts('recommended', 7).matches.map((p) => p.name)).toEqual(['NE555']);
    // 7 V would destroy nothing yet, but no one recommends it.
    expect(volts('absolute_maximum', 7).matches.map((p) => p.name).sort()).toEqual(['NE555', 'SN74HC00']);
    expect(volts('recommended', 17).matches).toEqual([]);
    expect(volts('recommended', 7).notStated).toBe(parts.length - 2);
  });
  it('leaves out a figure marked as not available', () => {
    expect(searchLibrary(parts, '', { value: { property: 'thermal_resistance_ja', limit: 'characteristic' } }, BUILTIN_CATEGORIES).matches.map((p) => p.name)).toEqual(['SN74HC00']);
  });
  it('filters by category, source, maker, package, tag, 3D model and verification', () => {
    expect(find('', { categoryId: 'resistors' })).toEqual(['CRCW0805 series', 'Resistor']);
    expect(find('', { manufacturer: 'Vishay' })).toEqual(['CRCW0805 series']);
    expect(find('', { package: 'SOIC-8' })).toEqual(['NE555']);
    expect(find('', { tag: 'generic' })).toHaveLength(4);
    expect([find('', { verifiedOnly: true }), find('', { has3dModel: true }), find('', { sources: ['user'] })]).toEqual([[], [], []]);
    expect(find('', { ids: ['cf-ti-sn74hc00', 'cf-led', 'gone'] })).toEqual(['SN74HC00', 'LED']);
  });
  it('stays quick with a large library', () => {
    const many: ComponentSummary[] = Array.from({ length: 20_000 }, (_, i) => ({ ...parts[i % parts.length]!, id: `x${i}`, name: `Part ${i}` }));
    const start = performance.now();
    expect(searchLibrary(many, 'part 1999 timer', {}, BUILTIN_CATEGORIES).matches.length).toBeGreaterThan(0);
    duplicateFinder(many)(many[0]!);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('duplicates', () => {
  const timer = parts.find((p) => p.name === 'NE555')!;
  const ask = (change: Partial<ComponentSummary>) => duplicateFinder(parts)({ ...timer, id: 'new', ...change }).map((d) => [d.name, d.kind]);
  it('are found by number, however it is written', () => {
    expect(ask({ partNumber: 'ne-555', name: 'x' })).toEqual([['NE555', 'same_number']]);
    expect(ask({ partNumber: 'NE555', manufacturer: '', name: 'x' })).toEqual([['NE555', 'same_number']]);
    expect(ask({ partNumber: 'NE555', manufacturer: 'Other', name: 'x' })).toEqual([['NE555', 'alike']]);
  });
  it('are found by name, and by pinout when no number tells them apart', () => {
    expect(ask({ partNumber: '', name: 'ne 555' })).toEqual([['NE555', 'alike']]);
    expect(ask({ partNumber: '', name: 'x' })).toEqual([['NE555', 'alike']]);
    expect(ask({ partNumber: 'TLC555', name: 'x' })).toEqual([]);
  });
  it('never include the part itself, or call every resistor alike', () => {
    expect(duplicateFinder(parts)(timer)).toEqual([]);
    expect(duplicateFinder(parts)(parts.find((p) => p.id === 'cf-resistor')!)).toEqual([]);
  });
});
