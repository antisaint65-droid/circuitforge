import type { NetClass } from '../connectivity/model';
import { bool, type Infer, int, object, oneOf, optional, positiveInt, str } from '../core/schema';
import type { ProjectDocument } from '../project/model';
import type { DesignRules } from './model';
import { LIMIT_KINDS, type LimitKind } from './profiles';

/** An extra limit for part of a board. It can tighten the board-wide and net-class limits, never loosen them. */
export const designRuleSchema = object({
  id: str,
  createdAt: int,
  updatedAt: int,
  name: str,
  kind: oneOf(...LIMIT_KINDS),
  minimum: positiveInt,
  scope: oneOf('board', 'net_class', 'net', 'layer'),
  /** The net class, net or layer. Absent only when `scope` is `board`. */
  targetId: optional(str),
  enabled: bool,
});
export type DesignRule = Infer<typeof designRuleSchema>;

const BOARD_LIMIT: Partial<Record<LimitKind, keyof DesignRules>> = { track_width: 'minTrackWidth', clearance: 'minClearance', via_drill: 'minViaDrill', edge_clearance: 'minEdgeClearance' };
const CLASS_LIMIT: Partial<Record<LimitKind, 'trackWidth' | 'clearance' | 'viaDrill' | 'viaDiameter'>> = { track_width: 'trackWidth', clearance: 'clearance', via_drill: 'viaDrill', via_diameter: 'viaDiameter' };

export interface RuleTarget {
  netId: string | null;
  netClass: NetClass | undefined;
  layerIds: readonly string[];
}
export interface AppliedLimit {
  minimum: number;
  /** Who asks for it, when that is more than the board's or the net class's own limit. */
  setBy: string | null;
}

/** The strictest limit that applies, or null when nobody has set one. */
export function limitFor(doc: Pick<ProjectDocument, 'pcb' | 'designRules' | 'guardrails'>, kind: LimitKind, target: RuleTarget): AppliedLimit | null {
  let found: AppliedLimit | null = null;
  const ask = (minimum: number | undefined, setBy: string | null) => {
    if (minimum !== undefined && (!found || minimum > found.minimum)) found = { minimum, setBy };
  };
  const [board, netClass] = [BOARD_LIMIT[kind], CLASS_LIMIT[kind]];
  if (board) ask(doc.pcb.designRules[board], null);
  if (netClass) ask(target.netClass?.[netClass], null);
  const { profile } = doc.guardrails;
  if (profile) ask(profile.limits[kind], profile.name);
  for (const rule of doc.designRules) {
    if (!rule.enabled || rule.kind !== kind) continue;
    const applies =
      rule.scope === 'board' ||
      (rule.scope === 'net' && rule.targetId === target.netId) ||
      (rule.scope === 'net_class' && rule.targetId === target.netClass?.id) ||
      (rule.scope === 'layer' && rule.targetId !== undefined && target.layerIds.includes(rule.targetId));
    if (applies) ask(rule.minimum, `your rule “${rule.name}”`);
  }
  return found;
}

/** For the kinds that every board has a limit for. */
export const minimumFor = (kind: 'track_width' | 'clearance' | 'via_drill' | 'edge_clearance', target: RuleTarget, doc: Parameters<typeof limitFor>[0]): number => limitFor(doc, kind, target)!.minimum;
