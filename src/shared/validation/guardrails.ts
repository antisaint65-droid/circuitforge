import { type Infer, list, object, oneOf, optional, str } from '../core/schema';
import { fabProfileSchema } from '../pcb/profiles';

/** What this project asks of the checks. It belongs to the design, so it travels with it. Learning settings live elsewhere and cannot reach it. */
export const guardrailsSchema = object({
  /** Absent until the person picks one. */
  profile: optional(fabProfileSchema),
  /** Only rules that were changed. Locked rules ignore an entry here, whoever wrote it. */
  severities: list(object({ ruleId: str, severity: oneOf('error', 'warning', 'info', 'muted') })),
});
export type Guardrails = Infer<typeof guardrailsSchema>;
export type SeverityChoice = Guardrails['severities'][number]['severity'];

export const DEFAULT_GUARDRAILS: Guardrails = { severities: [] };
