import { useEffect, useState } from 'react';
import type { ProjectDocument } from '../project/model';
import { useServices } from '../services/context';
import { carryOver } from '../validation/engine';
import type { ValidationReport } from '../validation/model';

/**
 * The checks for a project, following it as it is edited. The service shares
 * one run between everything that asks. Null while a different project's checks
 * are still running, so counts never belong to the wrong one.
 *
 * A quick answer comes first. Until the board checks follow, what they found
 * for the last design stays beside it, so findings do not blink on every edit.
 */
export function useChecks(project: ProjectDocument): ValidationReport | null {
  const { validation } = useServices();
  const [result, setResult] = useState<{ projectId: string; report: ValidationReport } | null>(null);
  useEffect(
    () =>
      validation.watch(project, (report) =>
        setResult((shown) => ({ projectId: project.id, report: report.partial && !report.stopped && shown?.projectId === project.id ? carryOver(report, shown.report) : report })),
      ),
    [project, validation],
  );
  return result?.projectId === project.id ? result.report : null;
}
