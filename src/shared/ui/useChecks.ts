import { useEffect, useState } from 'react';
import type { ProjectDocument } from '../project/model';
import { useServices } from '../services/context';
import type { ValidationReport } from '../validation/model';

/**
 * The checks for a project. The service remembers the answer while the design
 * is unchanged, so any number of components can ask. Null while a different
 * project's checks are still running, so counts never belong to the wrong one.
 */
export function useChecks(project: ProjectDocument): ValidationReport | null {
  const { validation } = useServices();
  const [result, setResult] = useState<{ projectId: string; report: ValidationReport } | null>(null);
  useEffect(() => {
    let current = true;
    validation.run(project).then((report) => {
      if (current) setResult({ projectId: project.id, report });
    });
    return () => {
      current = false;
    };
  }, [project, validation]);
  return result?.projectId === project.id ? result.report : null;
}
