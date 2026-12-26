import { createProgressStore } from '@/shared/education/progress';
import { createEngineeringCore } from '@/shared/engineering/api';
import { StorageBusyError, type StorageDriver } from '@/shared/persistence/driver';
import { createIndexedDbDriver } from '@/shared/persistence/indexedDbDriver';
import { createMemoryDriver } from '@/shared/persistence/memoryDriver';
import { createProjectRepository } from '@/shared/project/repository';
import { createProjectStore } from '@/shared/project/store';
import { createRecordRepository } from '@/shared/records/repository';
import { createBrowserConditions } from '@/shared/resources/browserConditions';
import { createResourceManager } from '@/shared/resources/manager';
import type { Services } from '@/shared/services/context';
import { createSettingsStore } from '@/shared/settings/store';
import { createValidationService } from '@/shared/validation/service';
import { saveFile } from './platform';
import { createBrowserJournal, instantStorage, onPageLeaving } from './recovery';
import { STUDIOS } from './studios';

const createValidationWorker = () =>
  new Worker(new URL('../shared/validation/validation.worker.ts', import.meta.url), { type: 'module' });

/** The composition root: the one place where interfaces meet implementations. */
export async function createServices(): Promise<Services> {
  let driver: StorageDriver;
  try {
    driver = await createIndexedDbDriver();
  } catch (error) {
    // The projects are there, but not reachable from this page. Starting empty would be alarming and wrong.
    if (error instanceof StorageBusyError) throw error;
    // Private windows and locked-down browsers. The UI says so, loudly.
    driver = createMemoryDriver();
  }
  const resources = createResourceManager(createBrowserConditions());
  const repository = createProjectRepository(driver);
  const projects = createProjectStore(repository, createBrowserJournal());
  const validation = createValidationService(createValidationWorker, resources);
  const services: Services = {
    projects,
    settings: createSettingsStore(driver, instantStorage()),
    progress: createProgressStore(driver),
    validation,
    engineering: createEngineeringCore({ projects, repository, records: createRecordRepository(driver), validation }),
    resources,
    studios: STUDIOS,
    storageDurable: driver.durable,
    saveFile,
  };
  onPageLeaving(() => projects.getState().preserveUnsaved());
  await services.settings.getState().start();
  await services.progress.getState().start();
  await services.projects.getState().start();
  return services;
}
