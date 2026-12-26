import type { Result } from '../core/result';
import type { ProjectDocument } from '../project/model';
import type { KicadExport } from './projectExport';
import type { KicadReading, SourceFile } from './projectImport';

/** Whole KiCad projects, in and out. The code behind it arrives with the first use and runs beside the page. */
export interface KicadService {
  /** Makes nothing and keeps nothing. The answer holds a finished project, still to be added, or a question. */
  read(files: readonly SourceFile[], design?: string): Promise<Result<KicadReading>>;
  write(project: ProjectDocument): Promise<Result<KicadExport>>;
}
