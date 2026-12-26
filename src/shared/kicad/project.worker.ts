import type { ProjectDocument } from '../project/model';
import { serveRpc } from '../workers/rpc';
import { exportKicadProject } from './projectExport';
import { readKicadProject, type SourceFile } from './projectImport';

serveRpc(globalThis as unknown as Worker, {
  read: ({ files, now, design }: { files: SourceFile[]; now: number; design?: string }) => readKicadProject(files, now, design),
  write: ({ project, now }: { project: ProjectDocument; now: number }) => exportKicadProject(project, now),
});
