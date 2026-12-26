import { describe, expect, it } from 'vitest';
import { describeRange } from '../components/characteristics';
import { formatQuantity, parseQuantity } from './quantity';

describe('figures as engineers write them', () => {
  it('are read exactly', () => {
    const cases: [string, string, number][] = [
      ['4k7', 'Ω', 4700], ['2R2', 'Ω', 2.2], ['100n', 'F', 1e-7], ['100 nF', 'F', 1e-7], ['0.1uF', 'F', 1e-7], ['0.1 µF', 'F', 1e-7], ['10M', 'Ω', 1e7], ['3.3 V', 'V', 3.3], ['-0.5', 'V', -0.5],
      ['1.5e3', 'Hz', 1500], ['200 mA', 'A', 0.2], ['330 ohm', 'Ω', 330], ['85 °C', '°C', 85], ['5%', '%', 5], ['12', '', 12], ['−40', '°C', -40], ['.5', 'W', 0.5], ['1.75 m', 'V', 0.00175],
    ];
    for (const [text, unit, value] of cases) expect([text, parseQuantity(text, unit)]).toEqual([text, value]);
  });
  it('are refused when the unit is another one, or there is no figure', () => {
    for (const [text, unit] of [['5 V', 'A'], ['10 Ω', 'F'], ['abc', 'V'], ['', 'V'], ['5 k', '°C'], ['4k7k', 'Ω'], ['1,5', 'V'], ['2R2', 'F'], ['5 xV', 'V'], ['NaN', 'V'], ['Infinity', 'V']] as const) {
      expect([text, parseQuantity(text, unit)]).toEqual([text, null]);
    }
  });
  it('are written back the same way', () => {
    expect([formatQuantity(1e-7, 'F'), formatQuantity(4700, 'Ω'), formatQuantity(0, 'V'), formatQuantity(-0.225, 'A'), formatQuantity(1000, 'Ω'), formatQuantity(5, '%'), formatQuantity(155, '°C'), formatQuantity(1500, '')]).toEqual(['100 nF', '4.7 kΩ', '0 V', '-225 mA', '1 kΩ', '5%', '155 °C', '1500']);
    for (const value of [1e-12, 2.2e-9, 0.047, 1, 999, 1e6, 3.3e9]) expect(parseQuantity(formatQuantity(value, 'F'), 'F')).toBe(value);
  });
});

describe('ranges', () => {
  const say = (min?: number, max?: number, typ?: number, unit = 'V') => describeRange({ min, max, typ, unit });
  it('read in one unit when that is clear', () => {
    expect([say(-0.5, 7), say(1, 1e7, undefined, 'Ω'), say(-0.2, 0.2), say(undefined, 18), say(2, undefined), say(2, 6, 5), say(undefined, undefined, 0.025), say()]).toEqual([
      '-0.5 V to 7 V', '1 Ω to 10 MΩ', '±200 mV', 'up to 18 V', 'at least 2 V', '2 V to 6 V, typically 5 V', '25 mV', 'Not available',
    ]);
  });
});
