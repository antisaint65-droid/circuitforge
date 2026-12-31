import { createBenchmarkService } from '@/shared/benchmark/service';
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
import type { KicadService } from '@/shared/kicad/service';
import type { Services } from '@/shared/services/context';
import { preference } from '@/shared/settings/model';
import { createSettingsStore } from '@/shared/settings/store';
import { createSimulationService } from '@/shared/simulation/service';
import { createValidationService } from '@/shared/validation/service';
import { runInWorker } from '@/shared/workers/rpc';
import { applyAppearance } from './appearance';
import { deviceFacts, onlyOneTab, removeDatabase } from './device';
import { createOfflineSupport } from './offline';
import { saveFile } from './platform';
import { createBrowserJournal, instantStorage, onPageLeaving } from './recovery';
import { STUDIOS } from './studios';

const createValidationWorker = () =>
  new Worker(new URL('../shared/validation/validation.worker.ts', import.meta.url), { type: 'module' });

const BENCHMARK_STORAGE = 'circuitforge-benchmark';
/** When the next picture is drawn. A hidden page draws none, so then only a moment passes. */
const nextPicture = () =>
  new Promise<number>((resolve) => {
    const late = setTimeout(() => resolve(performance.now()), 5000);
    requestAnimationFrame(() => {
      clearTimeout(late);
      resolve(performance.now());
    });
  });

/** A worker that never answers must not hold up every import after it. Real files take seconds. */
const FILE_LIMIT = 300_000;

/** Started for each import and stopped after it, so a large library leaves no memory behind. */
const readImportFiles = (files: readonly ImportFile[], signal: AbortSignal): Promise<ImportBatch> =>
  runInWorker(() => new Worker(new URL('../shared/library/import.worker.ts', import.meta.url), { type: 'module' }), 'read', { files, now: Date.now() }, signal, () => readLibraryFiles(files, Date.now()));

/** As above, for whole KiCad projects. The code for it is only downloaded, and only run, when it is asked for. */
const kicadJob = <T>(method: 'read' | 'write', payload: object, signal: AbortSignal, here: () => Promise<T>): Promise<T> =>
  runInWorker(() => new Worker(new URL('../shared/kicad/project.worker.ts', import.meta.url), { type: 'module' }), method, { ...payload, now: Date.now() }, signal, here);
const createKicadService = (resources: Services['resources']): KicadService => ({
  read: (files, design) =>
    resources.run({ kind: 'import', priority: 'normal', maxRunMs: FILE_LIMIT }, (signal) => kicadJob('read', { files, design }, signal, async () => (await import('@/shared/kicad/projectImport')).readKicadProject(files, Date.now(), design))),
  write: (project) =>
    resources.run({ kind: 'export', priority: 'normal', maxRunMs: FILE_LIMIT }, (signal) => kicadJob('write', { project }, signal, async () => (await import('@/shared/kicad/projectExport')).exportKicadProject(project, Date.now()))),
});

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
    return { rendering: preference(current, 'rendering'), profile: preference(current, 'profile') };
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
  const library = createComponentLibrary(createLibraryRepository(driver), (files) => resources.run({ kind: 'import', priority: 'normal', maxRunMs: FILE_LIMIT }, (signal) => readImportFiles(files, signal)));
  const records = createRecordRepository(driver);
  const services: Services = {
    projects,
    settings,
    offline: createOfflineSupport(settings),
    progress: createProgressStore(driver),
    validation,
    engineering: createEngineeringCore({ projects, repository, records, validation, library }),
    library,
    kicad: createKicadService(resources),
    records,
    resources,
    // The place for an engine. None is installed: see docs/SIMULATION.md.
    simulation: createSimulationService(null, resources, () => projects.getState().current),
    benchmark: createBenchmarkService({
      diary: instantStorage(),
      alone: (work) => onlyOneTab(BENCHMARK_STORAGE, work),
      device: () => deviceFacts(settings.getState().settings),
      removeStorage: () => removeDatabase(BENCHMARK_STORAGE),
      tools: async () => ({
        // A database of its own. The person's projects are in another one, which the test is never given.
        openStore: async () => createProjectStore(createProjectRepository(await createIndexedDbDriver(BENCHMARK_STORAGE))),
        removeStorage: () => removeDatabase(BENCHMARK_STORAGE),
        createValidationWorker,
        createLoadWorker: () => new Worker(new URL('../shared/benchmark/synthetic.worker.ts', import.meta.url), { type: 'module' }),
        resources,
        draw: (await STUDIOS.find((s) => s.measure)?.measure?.().catch(() => null)) ?? null,
        device: deviceFacts(settings.getState().settings),
        isHidden: () => document.hidden,
        onHidden: (tell) => {
          const look = () => document.hidden && tell();
          document.addEventListener('visibilitychange', look);
          return () => document.removeEventListener('visibilitychange', look);
        },
        nextPicture,
        memoryMb: () => {
          const used = (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
          return used === undefined ? null : used / 1e6;
        },
        now: () => performance.now(),
      }),
    }),
    studios: STUDIOS,
    storageDurable: driver.durable,
    saveFile,
  };
  onPageLeaving(() => projects.getState().preserveUnsaved());
  await services.progress.getState().start();
  await services.projects.getState().start();
  return services;
}
