import { serveRpc } from '../workers/rpc';
import { type ImportFile, readLibraryFiles } from './exchange';

serveRpc(globalThis as unknown as Worker, { read: ({ files, now }: { files: ImportFile[]; now: number }) => readLibraryFiles(files, now) });
