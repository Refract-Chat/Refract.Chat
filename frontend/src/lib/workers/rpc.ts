/**
 * Calls into a Web Worker as if it were a module of async functions: the
 * standard way work leaves the main thread here. The worker `expose`s an
 * object of functions; the page `connect`s to it and awaits them.
 *
 *   // thing.worker.ts
 *   expose({ heavy: (input: string) => compute(input) });
 *   export type ThingApi = typeof api;
 *
 *   // page
 *   const thing = connect<ThingApi>(new Worker(new URL("./thing.worker.ts", import.meta.url), { type: "module" }));
 *   await thing.heavy("…");
 *
 * Arguments and answers go by structured clone, so they are plain data. See
 * website/src/docs/internals/index.md for when to reach for a worker.
 */

type AnyFunction = (...args: any[]) => unknown;

/** each of a worker's functions, as the page calls it: always async */
export type Remote<Api> = {
  [Name in keyof Api]: Api[Name] extends (...args: infer Args) => infer Result
    ? (...args: Args) => Promise<Awaited<Result>>
    : never;
};

interface Request {
  id: number;
  method: string;
  args: unknown[];
}

type Response = { id: number; result: unknown } | { id: number; error: string };

/** the worker's side: answer every call to one of these functions */
export function expose(api: Record<string, AnyFunction>): void {
  // typed loosely: the page's TypeScript setup has no worker globals
  const scope = self as unknown as {
    onmessage: ((event: MessageEvent<Request>) => void) | null;
    postMessage: (message: Response) => void;
  };
  scope.onmessage = async ({ data }) => {
    try {
      const run = api[data.method];
      if (!run) throw new Error(`no such worker function: ${data.method}`);
      scope.postMessage({ id: data.id, result: await run(...data.args) });
    } catch (error) {
      scope.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
    }
  };
}

/** the page's side: the worker's functions, each returning a promise of its answer */
export function connect<Api>(worker: Worker): Remote<Api> {
  let nextId = 0;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  worker.onmessage = ({ data }: MessageEvent<Response>) => {
    const call = waiting.get(data.id);
    if (!call) return;
    waiting.delete(data.id);
    if ("error" in data) call.reject(new Error(data.error));
    else call.resolve(data.result);
  };
  // a worker that failed to load fails every call waiting on it, rather than leaving them hanging
  worker.onerror = (event) => {
    const error = new Error(event.message || "worker failed");
    waiting.forEach((call) => call.reject(error));
    waiting.clear();
  };

  return new Proxy({} as Remote<Api>, {
    get: (_target, method) =>
      typeof method !== "string"
        ? undefined
        : (...args: unknown[]) =>
            new Promise((resolve, reject) => {
              const id = nextId++;
              waiting.set(id, { resolve, reject });
              worker.postMessage({ id, method, args } satisfies Request);
            }),
  });
}
