// PROTOTYPE (ENG-8699), throwaway. Stress handlers written against the Web API only
// (`Request` in, `Response` out), mounted unchanged on Hono and on Fastify (through the bridge).
// No app imports: these checks are about the framework and the bridge, not the route code.

export const counters = {
  uploadsActive: 0,
  uploadsDone: 0,
  uploadsFailed: 0,
  uploadsRejected: 0,
  streamsActive: 0,
  streamsStoppedByCancel: 0,
  streamsStoppedBySignal: 0,
  streamsFinished: 0,
  mcpActive: 0,
  mcpStoppedBySignal: 0,
  mcpFinished: 0,
  mcpTicksAfterDisconnect: 0,
};

/** Aborted on SIGTERM: long streams say goodbye and end instead of being cut. */
export const shutdown = new AbortController();

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const problem = (status: number, title: string): Response =>
  json({ status, title }, status, { "content-type": "application/problem+json" });

/**
 * `POST /stress/upload?limit=<bytes>&touch=0|1`: reads the body as a stream and counts it.
 * Over the limit by Content-Length: 413 before any byte is read (`touch=1` first reads `request.body`,
 * the getter only, as Hono's `bodyLimit()` and our own `asWebHandler` do). Over the limit while
 * streaming (no or lying Content-Length): the reader is cancelled and 413 follows.
 */
export const upload = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const limit = Number(url.searchParams.get("limit") ?? 2 ** 31);
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (url.searchParams.get("touch") === "1") void request.body;
  if (declared > limit) {
    counters.uploadsRejected++;
    return problem(413, "Payload Too Large (by Content-Length)");
  }
  if (!request.body) return json({ bytes: 0 });

  counters.uploadsActive++;
  const reader = request.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel("over limit").catch(() => undefined);
        counters.uploadsRejected++;
        return problem(413, "Payload Too Large (while streaming)");
      }
    }
    counters.uploadsDone++;
    return json({ bytes });
  } catch {
    counters.uploadsFailed++; // the client went away mid-body
    return problem(400, "Body aborted");
  } finally {
    counters.uploadsActive--;
  }
};

const encoder = new TextEncoder();

/**
 * `GET /stress/sse`: one event every 50 ms, for ever. Stops ONLY through the stream's `cancel()`,
 * which is what the framework must call when the client goes away (`request.signal` is ignored here
 * on purpose; `/stress/mcp` tests that one).
 */
export const sse = (_request: Request): Response => {
  let timer: NodeJS.Timeout | undefined;
  let onShutdown: (() => void) | undefined;
  const stop = () => {
    clearInterval(timer);
    if (onShutdown) shutdown.signal.removeEventListener("abort", onShutdown);
    counters.streamsActive--;
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      counters.streamsActive++;
      let n = 0;
      timer = setInterval(() => controller.enqueue(encoder.encode(`id: ${++n}\ndata: tick\n\n`)), 50);
      onShutdown = () => {
        controller.enqueue(encoder.encode("event: shutdown\ndata: bye\n\n"));
        stop();
        counters.streamsFinished++;
        controller.close();
      };
      shutdown.signal.addEventListener("abort", onShutdown, { once: true });
    },
    cancel() {
      stop();
      counters.streamsStoppedByCancel++;
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
};

/**
 * `POST /stress/mcp`: MCP Streamable-HTTP shape: a JSON-RPC request in, an event stream out with
 * progress notifications and then the result. The "tool" is a loop doing work every 50 ms; it stops
 * ONLY when `request.signal` aborts, and counts the ticks it did after the stream was cancelled, so a
 * framework that never aborts the signal shows up as work done for nobody.
 */
export const mcp = async (request: Request): Promise<Response> => {
  const rpc = (await request.json()) as { id: number; params?: { ticks?: number } };
  const ticks = rpc.params?.ticks ?? 200;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      counters.mcpActive++;
      const send = (message: unknown) => {
        if (!cancelled) controller.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify(message)}\n\n`));
      };
      try {
        for (let i = 1; i <= ticks; i++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          if (request.signal.aborted) {
            counters.mcpStoppedBySignal++;
            return;
          }
          if (shutdown.signal.aborted) break;
          if (cancelled) counters.mcpTicksAfterDisconnect++;
          send({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: i, total: ticks } });
        }
        send({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "done" }] } });
        counters.mcpFinished++;
        if (!cancelled) controller.close();
      } finally {
        counters.mcpActive--;
      }
    },
    cancel() {
      cancelled = true;
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
};

/**
 * `GET /stress/stream-error?mb=<n>`: sends n MB (default 4, more than the socket buffers hold, as in
 * honojs/node-server#442), then the stream errors. `mb=0` fails after three small chunks.
 */
export const streamError = (request: Request): Response => {
  const megabytes = Number(new URL(request.url).searchParams.get("mb") ?? 4);
  const chunk = new Uint8Array(megabytes === 0 ? 16 : 64 * 1024).fill(0x2e);
  const total = megabytes === 0 ? 48 : megabytes * 1024 * 1024;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if ((sent += chunk.length) > total) controller.error(new Error("database lost"));
      else controller.enqueue(chunk);
    },
  });
  return new Response(body, { headers: { "content-type": "text/csv" } });
};

/** `GET /stress/slow?ms=`: a plain request that takes a while, to be in flight at SIGTERM. */
export const slow = async (request: Request): Promise<Response> => {
  const ms = Number(new URL(request.url).searchParams.get("ms") ?? 1000);
  await new Promise((resolve) => setTimeout(resolve, ms));
  return json({ sleptMs: ms });
};

export const stats = (sockets: number, extra: Record<string, unknown> = {}): Response =>
  json({
    ...counters,
    sockets,
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
    heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
    externalMB: Math.round(process.memoryUsage().external / 1048576),
    ...extra,
  });
