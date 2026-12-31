// PROTOTYPE (ENG-8699), throwaway. What the single container runs beside the API framework, the same
// for both candidates: an in-process BullMQ worker, a child process standing in for Next behind a
// plain `node:http` proxy, and the SIGTERM sequence.
import { Queue, Worker } from "bullmq";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { type IncomingMessage, type Server, type ServerResponse, request as httpRequest } from "node:http";
import { join } from "node:path";
import { shutdown } from "./handlers";

const childPort = Number(process.env.CHILD_PORT ?? 0);
let child: ChildProcess | undefined;
let worker: Worker | undefined;
let queue: Queue | undefined;

export const isNextPath = (url = ""): boolean => url.startsWith("/next/");

/** Plain `node:http` proxy to the child, streams piped both ways. */
export const proxyToNext = (req: IncomingMessage, res: ServerResponse): void => {
  const upstream = httpRequest(
    { host: "127.0.0.1", port: childPort, path: req.url, method: req.method, headers: req.headers },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    }
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
};

export const startSiblings = async (name: string): Promise<void> => {
  if (childPort) {
    child = spawn(process.execPath, [join(__dirname, "child-next.mjs")], { stdio: "inherit" });
  }
  if (process.env.REDIS_URL) {
    const { hostname, port } = new URL(process.env.REDIS_URL);
    const connection = { host: hostname, port: Number(port), maxRetriesPerRequest: null };
    queue = new Queue(`eng8699-${name}`, { connection });
    worker = new Worker(
      `eng8699-${name}`,
      async (job) => {
        console.log(`[worker] job ${job.id} started`);
        await new Promise((resolve) => setTimeout(resolve, job.data.ms));
        console.log(`[worker] job ${job.id} done`);
      },
      { connection }
    );
    await worker.waitUntilReady();
  }
};

export const addJob = async (ms: number): Promise<Response> => {
  const job = await queue?.add("sleep", { ms });
  return new Response(JSON.stringify({ jobId: job?.id ?? null }), { headers: { "content-type": "application/json" } });
};

/** SIGTERM: streams say goodbye, the HTTP server drains, the worker finishes its job, the child goes last. */
export const installShutdown = (server: Server, closeServer: () => Promise<unknown>): void => {
  process.once("SIGTERM", () => {
    const started = performance.now();
    const log = (message: string) => console.log(`[shutdown +${Math.round(performance.now() - started)}ms] ${message}`);
    const deadline = setTimeout(() => {
      log("DEADLINE 15s: forcing connections closed, exit 1");
      server.closeAllConnections();
      process.exit(1);
    }, 15_000);
    void (async () => {
      log("SIGTERM");
      shutdown.abort();
      await Promise.all([
        closeServer().then(() => log("http server closed")),
        worker?.close().then(() => log("worker closed (active job finished)")),
      ]);
      await queue?.close();
      if (child) {
        child.kill("SIGTERM");
        const [code] = await once(child, "exit");
        log(`child exited code=${code}`);
      }
      clearTimeout(deadline);
      log("exit 0");
      process.exit(0);
    })();
  });
};
