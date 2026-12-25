import type { StorageDriver } from '@/shared/persistence/driver';
import { createIndexedDbDriver } from '@/shared/persistence/indexedDbDriver';
import { createMemoryDriver } from '@/shared/persistence/memoryDriver';
import { createProjectRepository } from '@/shared/project/repository';
import { createProjectStore } from '@/shared/project/store';
import { createBrowserConditions } from '@/shared/resources/browserConditions';
import { createResourceManager } from '@/shared/resources/manager';
import type { Services } from '@/shared/services/context';
import { createSettingsStore } from '@/shared/settings/store';
import { createValidationService } from '@/shared/validation/service';
import { saveFile } from './platform';
import { STUDIOS } from './studios';

const createValidationWorker = () =>
  new Worker(new URL('../shared/validation/validation.worker.ts', import.meta.url), { type: 'module' });

/** The composition root: the one place where interfaces meet implementations. */
export async function createServices(): Promise<Services> {
  let driver: StorageDriver;
  try {
    driver = await createIndexedDbDriver();
  } catch {
    // Private windows and locked-down browsers. The UI says so, loudly.
    driver = createMemoryDriver();
  }
  const resources = createResourceManager(createBrowserConditions());
  const services: Services = {
    projects: createProjectStore(createProjectRepository(driver)),
    settings: createSettingsStore(driver),
    validation: createValidationService(createValidationWorker, resources),
    resources,
    studios: STUDIOS,
    storageDurable: driver.durable,
    saveFile,
  };
  await services.settings.getState().start();
  await services.projects.getState().start();
  return services;
}
