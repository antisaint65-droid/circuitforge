import type { ProjectDocument } from '../project/model';
import type { DeviceResourceManager } from '../resources/manager';
import { connectRpc } from '../workers/rpc';
import { validateProject } from './engine';
import type { ValidationReport } from './model';

export interface ValidationService {
  run(doc: ProjectDocument): Promise<ValidationReport>;
}

/**
 * Checks run in a worker. If one cannot start, they run here instead: slower,
 * never skipped. They count as interactive work, so no budget holds them back.
 */
export function createValidationService(createWorker: () => Worker, resources?: DeviceResourceManager): ValidationService {
  let remote: ReturnType<typeof connectRpc> | null = null;
  try {
    remote = connectRpc(createWorker());
  } catch {
    remote = null;
  }
  const check = async (doc: ProjectDocument): Promise<ValidationReport> => {
    if (remote) {
      try {
        return (await remote.call('validate', doc)) as ValidationReport;
      } catch {
        remote = null;
      }
    }
    return validateProject(doc);
  };
  return {
    run: (doc) => (resources ? resources.run({ kind: 'validation', priority: 'interactive' }, () => check(doc)) : check(doc)),
  };
}
