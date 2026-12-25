import type { ProjectDocument } from '../project/model';
import { serveRpc } from '../workers/rpc';
import { validateProject } from './engine';

serveRpc(globalThis as unknown as Worker, { validate: (doc: ProjectDocument) => validateProject(doc) });
