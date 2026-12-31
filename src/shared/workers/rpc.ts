/** Request/response over postMessage. DRC, simulation and WebAssembly workers all use this. */
type Port = Pick<Worker, 'postMessage' | 'addEventListener' | 'removeEventListener'>;
/** `progress` sends something back before the answer is ready. */
type Handler = (payload: never, progress: (value: unknown) => void) => unknown;

interface Request {
  id: number;
  method: string;
  payload: unknown;
}
interface Failure {
  message: string;
  code?: string;
}
type Reply = { id: number; progress: unknown } | { id: number; ok: true; value: unknown } | { id: number; ok: false; error: Failure };

/** An error with a code that code can act on. It keeps the code on its way out of a worker. */
export class WorkerError extends Error {
  constructor(message: string, readonly code: string = 'failed') {
    super(message);
    this.name = 'WorkerError';
  }
}
const failureOf = (error: unknown): Failure => (error instanceof WorkerError ? { message: error.message, code: error.code } : { message: error instanceof Error ? error.message : String(error) });

/** Hands these buffers over with an answer instead of copying them. Whoever answers cannot use them afterwards. */
export class Transfer<T> {
  constructor(readonly value: T, readonly buffers: ArrayBuffer[]) {}
}

export function serveRpc(port: Pick<Port, 'postMessage' | 'addEventListener'>, handlers: Record<string, Handler>): void {
  port.addEventListener('message', async (event) => {
    const { id, method, payload } = (event as MessageEvent<Request>).data;
    try {
      const handler = handlers[method];
      if (!handler) throw new Error(`Unknown worker method "${method}"`);
      const answer = await handler(payload as never, (progress) => port.postMessage({ id, progress } satisfies Reply));
      if (answer instanceof Transfer) port.postMessage({ id, ok: true, value: answer.value } satisfies Reply, answer.buffers);
      else port.postMessage({ id, ok: true, value: answer } satisfies Reply);
    } catch (error) {
      // Also when the answer itself could not be sent: silence would leave the caller waiting.
      port.postMessage({ id, ok: false, error: failureOf(error) } satisfies Reply);
    }
  });
}

export interface RpcConnection {
  call(method: string, payload: unknown, onProgress?: (value: unknown) => void): Promise<unknown>;
  /**
   * Must be called when the worker is terminated. A terminated worker says
   * nothing, so this is what settles the calls still waiting for it.
   */
  close(reason: Error): void;
}

export function connectRpc(port: Port): RpcConnection {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress?: (value: unknown) => void }>();
  let nextId = 0;
  let closed: Error | null = null;

  const onMessage = (event: Event) => {
    const reply = (event as MessageEvent<Reply>).data;
    const waiting = pending.get(reply.id);
    if ('progress' in reply) return waiting?.onProgress?.(reply.progress);
    pending.delete(reply.id);
    if (reply.ok) waiting?.resolve(reply.value);
    else waiting?.reject(new WorkerError(reply.error.message, reply.error.code));
  };
  // A worker that fails to load reports it here, not as a reply. An unreadable reply cannot be matched to its call.
  const onFailure = () => close(new WorkerError('The background worker stopped', 'worker-stopped'));
  const listening = [['message', onMessage], ['error', onFailure], ['messageerror', onFailure]] as const;
  const close = (reason: Error) => {
    if (closed) return;
    closed = reason;
    for (const [type, listener] of listening) port.removeEventListener(type, listener);
    const waiting = [...pending.values()];
    pending.clear();
    for (const { reject } of waiting) reject(reason);
  };
  for (const [type, listener] of listening) port.addEventListener(type, listener);

  return {
    call(method, payload, onProgress) {
      if (closed) return Promise.reject(closed);
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject, ...(onProgress && { onProgress }) });
        try {
          port.postMessage({ id, method, payload } satisfies Request);
        } catch (error) {
          pending.delete(id);
          reject(error as Error);
        }
      });
    },
    close,
  };
}

/**
 * One job in a worker of its own, which ends with it. When the worker fails,
 * `here` does the job instead. When the job is cancelled, nothing does.
 */
export async function runInWorker<T>(create: () => Worker, method: string, payload: unknown, signal: AbortSignal, here: () => Promise<T> | T): Promise<T> {
  signal.throwIfAborted();
  let worker: Worker | null = null;
  let remote: RpcConnection | null = null;
  const stop = () => {
    remote?.close(signal.reason as Error);
    worker?.terminate();
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    worker = create();
    remote = connectRpc(worker);
    return (await remote.call(method, payload)) as T;
  } catch {
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', stop);
    remote?.close(new Error('This worker has finished'));
    worker?.terminate();
  }
  return here();
}
