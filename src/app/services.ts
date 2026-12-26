import { createProgressStore } from '@/shared/education/progress';
import { createEngineeringCore } from '@/shared/engineering/api';
import { type ImportBatch, type ImportFile, readLibraryFiles } from '@/shared/library/exchange';
import { createComponentLibrary } from '@/shared/library/library';
import { createLibraryRepository } from '@/shared/library/repository';
import { StorageBusyError, type StorageDriver } from '@/shared/persistence/driver';
import { createIndexedDbDriver } from '@/shared/persistence/indexedDbDriver';
import { createMemoryDriver } from '@/shared/persistence/memoryDriver';
import { createProjectRepository } from '@/shared/project/repository';
import { createProjectStore } from '@/shared/project/store';
import { createRecordRepository } from '@/shared/records/repository';
import { createBrowserConditions } from '@/shared/resources/browserConditions';
import { budgetFor, createResourceManager } from '@/shared/resources/manager';
import type { Services } from '@/shared/services/context';
import { preference } from '@/shared/settings/model';
import { createSettingsStore } from '@/shared/settings/store';
import { createValidationService } from '@/shared/validation/service';
import { connectRpc } from '@/shared/workers/rpc';
import { applyAppearance } from './appearance';
import { createOfflineSupport } from './offline';
import { saveFile } from './platform';
import { createBrowserJournal, instantStorage, onPageLeaving } from './recovery';
import { STUDIOS } from './studios';

const createValidationWorker = () =>
  new Worker(new URL('../shared/validation/validation.worker.ts', import.meta.url), { type: 'module' });

/** Started for each import and stopped after it, so a large library leaves no memory behind. */
async function readImportFiles(files: readonly ImportFile[], signal: AbortSignal): Promise<ImportBatch> {
  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('../shared/library/import.worker.ts', import.meta.url), { type: 'module' });
    signal.addEventListener('abort', () => worker?.terminate(), { once: true });
    return (await connectRpc(worker).call('read', { files, now: Date.now() })) as ImportBatch;
  } catch {
    // The worker could not start or stopped. Reading here is slower but gives the same answer.
    return readLibraryFiles(files, Date.now());
  } finally {
    worker?.terminate();
  }
}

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
  const settings = createSettingsStore(driver, instantStorage());
  await settings.getState().start();
  // One manager, deciding from both what the device reports and what the person chose.
  const device = createBrowserConditions();
  const chosen = () => {
    const current = settings.getState().settings;
    return { rendering: preference(current, 'rendering'), performance: preference(current, 'performance') };
  };
  const resources = createResourceManager(
    {
      read: device.read,
      subscribe(onChange) {
        const stops = [device.subscribe(onChange), settings.subscribe(onChange)];
        return () => stops.forEach((stop) => stop());
      },
    },
    (conditions) => budgetFor(conditions, chosen()),
  );
  applyAppearance(settings, resources);
  const repository = createProjectRepository(driver);
  const projects = createProjectStore(repository, createBrowserJournal());
  const validation = createValidationService(createValidationWorker, resources);
  const library = createComponentLibrary(createLibraryRepository(driver), (files) => resources.run({ kind: 'import', priority: 'normal' }, (signal) => readImportFiles(files, signal)));
  const services: Services = {
    projects,
    settings,
    offline: createOfflineSupport(settings),
    progress: createProgressStore(driver),
    validation,
    engineering: createEngineeringCore({ projects, repository, records: createRecordRepository(driver), validation, library }),
    library,
    resources,
    studios: STUDIOS,
    storageDurable: driver.durable,
    saveFile,
  };
  onPageLeaving(() => projects.getState().preserveUnsaved());
  await services.progress.getState().start();
  await services.projects.getState().start();
  return services;
}
