import { err, ok, type Result } from '../core/result';
import { readProjectDocument } from './migrations';
import type { ProjectDocument } from './model';

/** The portable backup file: plain JSON, readable without CircuitForge. */
const FILE_KIND = 'circuitforge-project';
export const PROJECT_FILE_EXTENSION = '.cforge.json';

export const exportProject = (project: ProjectDocument, now = Date.now()): string =>
  JSON.stringify({ kind: FILE_KIND, exportedAt: new Date(now).toISOString(), project }, null, 2);

export function importProject(text: string): Result<ProjectDocument> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return err('That file is not a CircuitForge project file.');
  }
  const file = data as { kind?: unknown; project?: unknown } | null;
  if (file?.kind !== FILE_KIND) return err('That file is not a CircuitForge project file.');
  const project = readProjectDocument(file.project);
  return project.ok ? ok(project.value) : project;
}

export function projectFileName(name: string): string {
  const safe = name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-');
  return `${safe || 'project'}${PROJECT_FILE_EXTENSION}`;
}
