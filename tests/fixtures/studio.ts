import { STUDIOS } from '@/app/studios';
import type { EngineeringApi } from '@/shared/engineering/api';
import { createEngineeringCore } from '@/shared/engineering/api';
import type { EngineeringCommand } from '@/shared/engineering/commands';
import { BUILTIN_PARTS } from '@/shared/library/builtin';
import { readLibraryFiles } from '@/shared/library/exchange';
import { createComponentLibrary } from '@/shared/library/library';
import { createLibraryRepository } from '@/shared/library/repository';
import { createMemoryDriver } from '@/shared/persistence/memoryDriver';
import { createProjectDocument, type ProjectDocument } from '@/shared/project/model';
import { createProjectRepository } from '@/shared/project/repository';
import { createProjectStore, type ProjectStore } from '@/shared/project/store';
import { createRecordRepository } from '@/shared/records/repository';
import type { StudioId } from '@/shared/studio/ids';
import { createValidationService } from '@/shared/validation/service';

export interface Bench {
  store: ProjectStore;
  /** With exactly the permissions the studio has in the app. */
  studio: EngineeringApi;
  app: EngineeringApi;
  project(): ProjectDocument;
  /** Runs a command that must work. */
  run(command: EngineeringCommand): { id: string; notices: string[] };
  /** Runs a command that must be refused, and checks that nothing changed. */
  refusal(command: EngineeringCommand): string;
}

/** The real engine on a store in memory: only the browser is missing. */
export async function openBench(id: StudioId, doc: ProjectDocument = createProjectDocument({ name: 'Bench' })): Promise<Bench> {
  const driver = createMemoryDriver();
  const repository = createProjectRepository(driver);
  const store = createProjectStore(repository);
  const core = createEngineeringCore({
    projects: store,
    repository,
    records: createRecordRepository(driver),
    library: createComponentLibrary(createLibraryRepository(driver), async (files) => readLibraryFiles(files, 1)),
    validation: createValidationService(() => {
      throw new Error('no worker here');
    }),
  });
  await store.getState().open((await store.getState().add(doc)).id);
  const studio = core.forStudio(STUDIOS.find((s) => s.id === id)!);
  const project = () => studio.query.project()!;
  return {
    store,
    studio,
    app: core.api,
    project,
    run(command) {
      const result = studio.execute(command);
      if (!result.ok) throw new Error([result.error.message, ...result.error.details].join(' '));
      return { id: result.value.createdId ?? '', notices: result.value.notices };
    },
    refusal(command) {
      const before = project();
      const result = studio.execute(command);
      if (project() !== before) throw new Error('A refused command changed the project');
      return result.ok ? 'accepted' : result.error.message;
    },
  };
}

export const builtin = (id: string) => {
  const part = BUILTIN_PARTS.find((p) => p.definition.id === id);
  if (!part) throw new Error(`No built-in part ${id}`);
  return { definition: part.definition, symbols: part.symbols, footprints: part.footprints };
};
