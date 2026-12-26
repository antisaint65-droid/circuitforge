/** Request/response over postMessage. DRC, simulation and WebAssembly workers all use this. */
type Port = Pick<Worker, 'postMessage' | 'addEventListener'>;
/** `progress` sends something back before the answer is ready. */
type Handler = (payload: never, progress: (value: unknown) => void) => unknown;

interface Request {
  id: number;
  method: string;
  payload: unknown;
}
type Reply = { id: number; progress: unknown } | { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

export function serveRpc(port: Port, handlers: Record<string, Handler>): void {
  port.addEventListener('message', async (event) => {
    const { id, method, payload } = (event as MessageEvent<Request>).data;
    let reply: Reply;
    try {
      const handler = handlers[method];
      if (!handler) throw new Error(`Unknown worker method "${method}"`);
      reply = { id, ok: true, value: await handler(payload as never, (value) => port.postMessage({ id, progress: value } satisfies Reply)) };
    } catch (error) {
      reply = { id, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(reply);
  });
}

export function connectRpc(port: Port): { call(method: string, payload: unknown, onProgress?: (value: unknown) => void): Promise<unknown> } {
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; onProgress?: (value: unknown) => void }>();
  let nextId = 0;
  let broken: Error | null = null;

  port.addEventListener('message', (event) => {
    const reply = (event as MessageEvent<Reply>).data;
    const waiting = pending.get(reply.id);
    if ('progress' in reply) return waiting?.onProgress?.(reply.progress);
    pending.delete(reply.id);
    if (reply.ok) waiting?.resolve(reply.value);
    else waiting?.reject(new Error(reply.error));
  });
  // A worker that fails to load reports it here, not as a reply.
  port.addEventListener('error', () => {
    broken = new Error('The background worker stopped');
    for (const { reject } of pending.values()) reject(broken);
    pending.clear();
  });

  return {
    call(method, payload, onProgress) {
      if (broken) return Promise.reject(broken);
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject, ...(onProgress && { onProgress }) });
        port.postMessage({ id, method, payload } satisfies Request);
      });
    },
  };
}
