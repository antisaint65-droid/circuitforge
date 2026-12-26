import type { Connectivity, Net, NetClass, VoltageRange } from './model';

/**
 * Decides whether two nets may become one. Joining nets is an electrical claim
 * ("these are the same piece of metal"), so nothing is assumed compatible, and
 * no limit is dropped without either a refusal, an approval or a notice.
 */

/** A choice only the designer can make. */
export type MergeDecision = 'netClass' | 'domain';
/** For each decision, which net's setting the merged net keeps. */
export type MergeResolution = Partial<Record<MergeDecision, 'into' | 'from'>>;

export type MergeCode =
  | 'net-missing'
  | 'power-ground-short'
  | 'voltage-mismatch'
  | 'voltage-range-disjoint'
  | 'voltage-outside-range'
  | 'differential-pair-short'
  | 'differential-pair-conflict'
  | 'net-class-conflict'
  | 'domain-conflict'
  | 'constraint-inherited'
  | 'voltage-range-narrowed'
  | 'name-retired';

export interface MergeDiagnostic {
  code: MergeCode;
  /**
   * `blocking`: change the design first; approval cannot override it.
   * `needs_decision`: allowed once `resolution` answers `decision`.
   * `notice`: allowed; says what the merged net gained or lost.
   */
  level: 'blocking' | 'needs_decision' | 'notice';
  message: string;
  netIds: string[];
  decision?: MergeDecision;
}

export type MergeAssessment =
  | { ok: true; net: Net; differentialPairs: Connectivity['differentialPairs']; diagnostics: MergeDiagnostic[] }
  | { ok: false; diagnostics: MergeDiagnostic[] };

const CLASS_LIMITS = {
  trackWidth: 'track width',
  clearance: 'clearance',
  viaDiameter: 'via size',
  viaDrill: 'via drill',
} as const;
const looserLimits = (chosen: NetClass, other: NetClass): string[] =>
  (Object.keys(CLASS_LIMITS) as (keyof typeof CLASS_LIMITS)[])
    .filter((key) => chosen[key] < other[key])
    .map((key) => CLASS_LIMITS[key]);

const show = (range: VoltageRange) => `${range.min} V to ${range.max} V`;

export function assessNetMerge(
  c: Connectivity,
  intoId: string,
  fromId: string,
  resolution: MergeResolution = {},
): MergeAssessment {
  const diagnostics: MergeDiagnostic[] = [];
  const netIds = [intoId, fromId];
  const add = (level: MergeDiagnostic['level'], code: MergeCode, message: string, decision?: MergeDecision) =>
    diagnostics.push({ level, code, message, netIds, ...(decision && { decision }) });

  const into = c.nets.find((net) => net.id === intoId);
  const from = c.nets.find((net) => net.id === fromId);
  if (!into || !from) {
    add('blocking', 'net-missing', 'Both nets must exist to be merged');
    return { ok: false, diagnostics };
  }
  const names = `${into.name} and ${from.name}`;

  // Kind. Power and ground are never one node. Other mixes keep the more specific kind.
  let kind = into.kind;
  if ([into.kind, from.kind].includes('power') && [into.kind, from.kind].includes('ground')) {
    add('blocking', 'power-ground-short', `${names} are power and ground. Joining them is a short circuit.`);
  } else {
    const rank = { unspecified: 0, signal: 1, power: 2, ground: 2 } as const;
    kind = rank[from.kind] > rank[into.kind] ? from.kind : into.kind;
    if (kind !== into.kind) add('notice', 'constraint-inherited', `${into.name} becomes a ${kind} net.`);
    else if (kind !== from.kind && from.kind !== 'unspecified') {
      add('notice', 'constraint-inherited', `${from.name} was a ${from.kind} net and becomes ${kind}.`);
    }
  }

  // Two different stated voltages cannot share a conductor. If one is wrong, correct it first.
  const nominalVoltage = into.nominalVoltage ?? from.nominalVoltage;
  if (into.nominalVoltage !== undefined && from.nominalVoltage !== undefined) {
    if (Math.abs(into.nominalVoltage - from.nominalVoltage) > 1e-6) {
      add(
        'blocking',
        'voltage-mismatch',
        `${into.name} is ${into.nominalVoltage} V and ${from.name} is ${from.nominalVoltage} V.`,
      );
    }
  } else if (from.nominalVoltage !== undefined) {
    add('notice', 'constraint-inherited', `${into.name} takes on ${from.nominalVoltage} V from ${from.name}.`);
  }

  // Both sets of parts must survive, so the merged limits are the overlap.
  let voltageRange = into.voltageRange ?? from.voltageRange;
  if (into.voltageRange && from.voltageRange) {
    voltageRange = {
      min: Math.max(into.voltageRange.min, from.voltageRange.min),
      max: Math.min(into.voltageRange.max, from.voltageRange.max),
    };
    if (voltageRange.min > voltageRange.max) {
      add(
        'blocking',
        'voltage-range-disjoint',
        `No voltage suits both: ${into.name} allows ${show(into.voltageRange)}, ${from.name} allows ${show(from.voltageRange)}.`,
      );
    } else if (voltageRange.min !== into.voltageRange.min || voltageRange.max !== into.voltageRange.max) {
      add('notice', 'voltage-range-narrowed', `The limits narrow to ${show(voltageRange)}.`);
    }
  } else if (from.voltageRange) {
    add('notice', 'constraint-inherited', `${into.name} takes on the limits ${show(from.voltageRange)} from ${from.name}.`);
  }
  if (
    voltageRange &&
    voltageRange.min <= voltageRange.max &&
    nominalVoltage !== undefined &&
    (nominalVoltage < voltageRange.min || nominalVoltage > voltageRange.max)
  ) {
    add('blocking', 'voltage-outside-range', `${nominalVoltage} V is outside the limits ${show(voltageRange)}.`);
  }

  const currents = [into.maxCurrent, from.maxCurrent].filter((a) => a !== undefined);
  const maxCurrent = currents.length ? Math.max(...currents) : undefined;
  if (maxCurrent !== into.maxCurrent) add('notice', 'constraint-inherited', `${into.name} takes on the larger expected current, ${maxCurrent} A, from ${from.name}.`);

  // Domains. Joining two may be right (one star ground) or may bridge an isolation barrier.
  let domainId = into.domainId ?? from.domainId;
  if (into.domainId && from.domainId && into.domainId !== from.domainId) {
    const domains = [into.domainId, from.domainId].map((id) => c.domains.find((d) => d.id === id));
    if (resolution.domain) {
      domainId = resolution.domain === 'into' ? into.domainId : from.domainId;
      const [kept, lost] = resolution.domain === 'into' ? domains : [domains[1], domains[0]];
      add('notice', 'domain-conflict', `The net moves from ${lost?.name ?? 'an unknown domain'} to ${kept?.name ?? 'an unknown domain'}, as chosen.`);
    } else {
      const barrier = domains.some((d) => d?.isolated) ? ' This bridges an isolation barrier.' : '';
      add(
        'needs_decision',
        'domain-conflict',
        `${names} are in different electrical domains (${domains.map((d) => d?.name ?? 'unknown').join(', ')}).${barrier}`,
        'domain',
      );
    }
  } else if (from.domainId && !into.domainId) {
    add('notice', 'constraint-inherited', `${into.name} joins the electrical domain of ${from.name}.`);
  }

  // Net classes. Only the designer knows which set of limits is the right one.
  let netClassId = into.netClassId;
  if (into.netClassId !== from.netClassId) {
    const intoClass = c.netClasses.find((k) => k.id === into.netClassId);
    const fromClass = c.netClasses.find((k) => k.id === from.netClassId);
    const labels = `${intoClass?.name ?? 'unknown'} and ${fromClass?.name ?? 'unknown'}`;
    if (resolution.netClass) {
      const [kept, lost] = resolution.netClass === 'into' ? [intoClass, fromClass] : [fromClass, intoClass];
      netClassId = resolution.netClass === 'into' ? into.netClassId : from.netClassId;
      const looser = kept && lost ? looserLimits(kept, lost) : [];
      add(
        'notice',
        'net-class-conflict',
        `The net keeps class ${kept?.name ?? 'unknown'}, as chosen.${looser.length ? ` Smaller minimum than before: ${looser.join(', ')}.` : ''}`,
      );
    } else {
      add('needs_decision', 'net-class-conflict', `${names} use different net classes (${labels}).`, 'netClass');
    }
  }

  // Differential pairs name their two nets, so membership moves with the surviving id.
  const pairOf = (id: string) => c.differentialPairs.filter((p) => p.positiveNetId === id || p.negativeNetId === id);
  const intoPairs = pairOf(intoId);
  const fromPairs = pairOf(fromId);
  const shared = intoPairs.find((p) => fromPairs.includes(p));
  if (shared) {
    add('blocking', 'differential-pair-short', `${names} are the two halves of differential pair ${shared.name}.`);
  } else if (intoPairs.length && fromPairs.length) {
    add('blocking', 'differential-pair-conflict', `${names} belong to different differential pairs.`);
  } else if (fromPairs[0]) {
    add('notice', 'constraint-inherited', `${into.name} takes the place of ${from.name} in pair ${fromPairs[0].name}.`);
  }

  if (into.name !== from.name) add('notice', 'name-retired', `The name ${from.name} is no longer used.`);
  if (diagnostics.some((d) => d.level !== 'notice')) return { ok: false, diagnostics };

  const rename = (id: string) => (id === fromId ? intoId : id);
  const known = new Set(into.pins.map((p) => `${p.componentId}/${p.pinId}`));
  return {
    ok: true,
    diagnostics,
    differentialPairs: fromPairs.length
      ? c.differentialPairs.map((p) => ({ ...p, positiveNetId: rename(p.positiveNetId), negativeNetId: rename(p.negativeNetId) }))
      : c.differentialPairs,
    net: {
      id: into.id,
      name: into.name,
      netClassId,
      pins: [...into.pins, ...from.pins.filter((p) => !known.has(`${p.componentId}/${p.pinId}`))],
      kind,
      ...(nominalVoltage !== undefined && { nominalVoltage }),
      ...(voltageRange && { voltageRange }),
      ...(maxCurrent !== undefined && { maxCurrent }),
      ...(domainId !== undefined && { domainId }),
    },
  };
}
