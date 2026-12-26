import type { NetClass } from '../connectivity/model';
import { bool, type Infer, int, object, oneOf, optional, positiveInt, str } from '../core/schema';
import type { DesignRules } from './model';

/** An extra limit for part of a board. It can tighten the board-wide and net-class limits, never loosen them. */
export const designRuleSchema = object({
  id: str,
  createdAt: int,
  updatedAt: int,
  name: str,
  kind: oneOf('track_width', 'clearance', 'via_drill'),
  minimum: positiveInt,
  scope: oneOf('board', 'net_class', 'net', 'layer'),
  /** The net class, net or layer. Absent only when `scope` is `board`. */
  targetId: optional(str),
  enabled: bool,
});
export type DesignRule = Infer<typeof designRuleSchema>;

const BOARD_LIMIT = { track_width: 'minTrackWidth', clearance: 'minClearance', via_drill: 'minViaDrill' } as const;
const CLASS_LIMIT = { track_width: 'trackWidth', clearance: 'clearance', via_drill: 'viaDrill' } as const;

export interface RuleTarget {
  netId: string | null;
  netClass: NetClass | undefined;
  layerIds: readonly string[];
}

/** The strictest limit that applies. */
export function minimumFor(
  kind: DesignRule['kind'],
  target: RuleTarget,
  board: DesignRules,
  rules: readonly DesignRule[],
): number {
  let minimum = Math.max(board[BOARD_LIMIT[kind]], target.netClass?.[CLASS_LIMIT[kind]] ?? 0);
  for (const rule of rules) {
    if (!rule.enabled || rule.kind !== kind || rule.minimum <= minimum) continue;
    const applies =
      rule.scope === 'board' ||
      (rule.scope === 'net' && rule.targetId === target.netId) ||
      (rule.scope === 'net_class' && rule.targetId === target.netClass?.id) ||
      (rule.scope === 'layer' && rule.targetId !== undefined && target.layerIds.includes(rule.targetId));
    if (applies) minimum = rule.minimum;
  }
  return minimum;
}
