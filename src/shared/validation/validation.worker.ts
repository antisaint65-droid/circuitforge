import type { ProjectDocument } from '../project/model';
import { serveRpc } from '../workers/rpc';
import { validateProject } from './engine';

// This copy is the worker's own. Frozen, the rules can share what they look up in it.
serveRpc(globalThis as unknown as Worker, { validate: (doc: ProjectDocument, progress) => validateProject(Object.freeze(doc), undefined, progress) });
