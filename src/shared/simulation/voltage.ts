/**
 * What a voltage figure means. A number alone never says whether it is DC, RMS
 * or a peak, so nothing here is just a number.
 *
 * This is how a simulator will describe voltages. The project itself still has
 * one DC figure for each net, and no limit is judged with these: both wait for
 * Phase 8B. See docs/AC_VOLTAGE.md.
 */
export type VoltageCondition = {
  /** What it is measured against. A voltage without this cannot be judged. */
  reference: { kind: 'net'; netId: string } | { kind: 'protective_earth' } | { kind: 'unknown' };
  /** A simulated figure must never pass for one that a person stated. */
  origin: 'stated' | 'simulated';
} & (
  | { kind: 'dc'; volts: number }
  | { kind: 'ac_rms'; volts: number; frequencyHz: number | null; waveform: Waveform; dcOffsetVolts?: number }
  | { kind: 'ac_peak'; volts: number; frequencyHz: number | null; waveform: Waveform; dcOffsetVolts?: number }
  | { kind: 'transient'; peakVolts: number; durationSeconds: number | null; repeatsPerSecond: number | null }
  /** Nobody stated it. Never the same as safe, and never zero. */
  | { kind: 'unknown'; reason: string }
);
export type Waveform = 'sine' | 'square' | 'triangle' | 'pulse' | 'other' | 'unknown';
