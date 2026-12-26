import { type Infer, num, object, oneOf, optional, str } from '../core/schema';
import { formatQuantity } from '../core/quantity';
import { provenanceSchema } from './provenance';

/**
 * What kind of limit a figure is. These are never interchangeable: a part at
 * its absolute maximum is at the edge of damage, not at a working condition.
 */
export const LIMITS = ['absolute_maximum', 'recommended', 'characteristic', 'nominal'] as const;
export type Limit = (typeof LIMITS)[number];
export const LIMIT_WORDS: Record<Limit, { label: string; meaning: string }> = {
  absolute_maximum: { label: 'Absolute maximum', meaning: 'Beyond this the part may be damaged. Not a working condition.' },
  recommended: { label: 'Recommended', meaning: 'The range the maker says to design for.' },
  characteristic: { label: 'Characteristic', meaning: 'How the part behaves under stated conditions.' },
  nominal: { label: 'Nominal value', meaning: 'The value the part is sold as.' },
};

export interface PropertyDefinition {
  id: string;
  label: string;
  /** The stored unit, without a prefix. */
  unit: string;
  /** `positive` figures of zero or less are entry mistakes. `magnitude` may be zero. */
  sign: 'any' | 'magnitude' | 'positive';
}
const property = (id: string, label: string, unit: string, sign: PropertyDefinition['sign'] = 'any'): PropertyDefinition => ({ id, label, unit, sign });

/** Known properties. Similar names stay separate entries, because datasheets mean different things by them. */
export const PROPERTIES: readonly PropertyDefinition[] = [
  property('supply_voltage', 'Supply voltage', 'V'),
  property('input_voltage', 'Input voltage', 'V'),
  property('output_voltage', 'Output voltage', 'V'),
  property('working_voltage', 'Working voltage', 'V'),
  property('reverse_voltage', 'Reverse voltage', 'V', 'magnitude'),
  property('forward_voltage', 'Forward voltage', 'V', 'magnitude'),
  property('drain_source_voltage', 'Drain-source voltage', 'V'),
  property('gate_source_voltage', 'Gate-source voltage', 'V'),
  property('gate_threshold_voltage', 'Gate threshold voltage', 'V'),
  property('collector_emitter_voltage', 'Collector-emitter voltage', 'V'),
  property('dropout_voltage', 'Dropout voltage', 'V', 'magnitude'),
  property('clamping_voltage', 'Clamping voltage', 'V', 'magnitude'),
  property('supply_current', 'Supply current', 'A'),
  property('rated_current', 'Rated current', 'A', 'magnitude'),
  property('output_current', 'Output current', 'A'),
  property('forward_current', 'Forward current', 'A', 'magnitude'),
  property('drain_current', 'Drain current', 'A'),
  property('collector_current', 'Collector current', 'A'),
  property('leakage_current', 'Leakage current', 'A'),
  property('saturation_current', 'Saturation current', 'A', 'magnitude'),
  property('power_dissipation', 'Power dissipation', 'W', 'positive'),
  property('resistance', 'Resistance', 'Ω', 'magnitude'),
  property('on_resistance', 'On resistance', 'Ω', 'positive'),
  property('series_resistance', 'Series resistance (ESR, DCR)', 'Ω', 'magnitude'),
  property('contact_resistance', 'Contact resistance', 'Ω', 'magnitude'),
  property('impedance', 'Impedance', 'Ω', 'positive'),
  property('capacitance', 'Capacitance', 'F', 'positive'),
  property('input_capacitance', 'Input capacitance', 'F', 'magnitude'),
  property('load_capacitance', 'Load capacitance', 'F', 'positive'),
  property('inductance', 'Inductance', 'H', 'positive'),
  property('tolerance', 'Tolerance (±)', '%', 'magnitude'),
  property('frequency', 'Frequency', 'Hz', 'positive'),
  property('bandwidth', 'Bandwidth', 'Hz', 'positive'),
  property('rise_time', 'Rise time', 's', 'magnitude'),
  property('fall_time', 'Fall time', 's', 'magnitude'),
  property('propagation_delay', 'Propagation delay', 's', 'magnitude'),
  property('turn_on_time', 'Turn-on time', 's', 'magnitude'),
  property('turn_off_time', 'Turn-off time', 's', 'magnitude'),
  property('recovery_time', 'Reverse recovery time', 's', 'magnitude'),
  property('gate_charge', 'Gate charge', 'C', 'magnitude'),
  property('current_gain', 'Current gain', '', 'positive'),
  property('ambient_temperature', 'Ambient temperature', '°C'),
  property('junction_temperature', 'Junction temperature', '°C'),
  property('storage_temperature', 'Storage temperature', '°C'),
  property('thermal_resistance_ja', 'Thermal resistance, junction to ambient', '°C/W', 'positive'),
  property('thermal_resistance_jc', 'Thermal resistance, junction to case', '°C/W', 'positive'),
  property('flash_memory', 'Flash memory', 'B', 'positive'),
  property('ram', 'RAM', 'B', 'positive'),
];
const byId = new Map(PROPERTIES.map((p) => [p.id, p]));
export const findProperty = (id: string): PropertyDefinition | undefined => byId.get(id);

export const characteristicSchema = object({
  /** An id from PROPERTIES, or `custom` with a `name`. */
  property: str,
  name: optional(str),
  limit: oneOf(...LIMITS),
  /** At least one is present unless the source says the figure is unavailable. Nothing is ever filled in. */
  min: optional(num),
  typ: optional(num),
  max: optional(num),
  unit: str,
  conditions: optional(str),
  /** Set when the figure holds for one package only. */
  packageId: optional(str),
  provenance: provenanceSchema,
});
export type Characteristic = Infer<typeof characteristicSchema>;

export const characteristicName = (c: Pick<Characteristic, 'property' | 'name'>): string => findProperty(c.property)?.label ?? c.name ?? 'Unnamed property';

/** 1 Ω to 10 MΩ would read badly as 0.000001 MΩ, so far-apart ends keep their own prefixes. */
const takesOnePrefix = ({ min, max }: { min?: number; max?: number }) => {
  const [low, high] = [Math.abs(min ?? 0), Math.abs(max ?? 0)].sort((a, b) => a - b) as [number, number];
  return high < 100 * low;
};

export function describeRange(c: Pick<Characteristic, 'min' | 'typ' | 'max' | 'unit'>): string {
  const widest = Math.max(...[c.min, c.max].map((v) => Math.abs(v ?? 0)));
  const show = (value: number) => formatQuantity(value, c.unit, value === c.typ || !takesOnePrefix(c) ? value : widest);
  const range =
    c.min !== undefined && c.max !== undefined
      ? c.min === -c.max && c.max !== 0
        ? `±${show(c.max)}`
        : c.min === c.max
          ? show(c.min)
          : `${show(c.min)} to ${show(c.max)}`
      : c.min !== undefined
        ? `at least ${show(c.min)}`
        : c.max !== undefined
          ? `up to ${show(c.max)}`
          : '';
  if (c.typ === undefined) return range || 'Not available';
  return range ? `${range}, typically ${show(c.typ)}` : show(c.typ);
}
