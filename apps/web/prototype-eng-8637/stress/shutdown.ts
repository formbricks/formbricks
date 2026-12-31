// PROTOTYPE (ENG-8699), throwaway. Graceful shutdown, one run.   REDIS_URL=... tsx stress/shutdown.ts <hono|fastify>
// Starts the server with a BullMQ worker in-process and a child standing in for Next, puts work in
// flight (SSE, MCP stream, slow request, proxied slow request, throttled upload, a 3 s job, an idle
// keep-alive socket), sends SIGTERM, and records how each one ended and how the process exited.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Agent, request as httpRequest } from "node:http";
import { join } from "node:path";

const framework = process.argv[2] === "fastify" ? "fastify" : "hono";
const port = framework === "hono" ? 3221 : 3222;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const t0 = performance.now();
const at = () => `+${Math.round(performance.now() - t0)}ms`;

type TCall = { path: string; method?: string; body?: string | Buffer; rate?: number; size?: number; agent?: Agent };

/** One request; resolves with how it ended. */
const call = ({ path, method = "GET", body, rate, size, agent }: TCall): Promise<string> =>
  new Promise((resolve) => {
    let received = "";
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        agent: agent ?? false,
        headers: size ? { "content-length": size } : body ? { "content-type": "application/json" } : {},
      },
      (res) => {
        res.setEncoding("utf8");
        res.on("data", (data: string) => (received = (received + data).slice(-160)));
        res.on("end", () => resolve(`${res.statusCode} clean end ${at()}, last: ${JSON.stringify(received.trim().split("\n\n").at(-1)?.slice(0, 70))}`));
        res.on("error", (error: NodeJS.ErrnoException) => resolve(`${res.statusCode} CUT (${error.code}) ${at()}`));
      }
    );
    req.on("error", (error: NodeJS.ErrnoException) => resolve(`no response: ${error.code} ${at()}`));
    if (size && rate) {
      const chunk = Buffer.alloc(256 * 1024, 0x61);
      let sent = 0;
      const timer = setInterval(() => {
        if (sent >= size || req.destroyed) return clearInterval(timer), void (sent >= size && req.end());
        req.write(chunk.subarray(0, Math.min(chunk.length, size - sent)));
        sent += chunk.length;
      }, (chunk.length / rate) * 1000);
    } else req.end(body);
  });

const main = async () => {
  const server = spawn(process.execPath, ["--import", "tsx", join(__dirname, `${framework}-server.ts`)], {
    env: { ...process.env, PORT: String(port), CHILD_PORT: String(port + 10) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines: string[] = [];
  let ready: () => void = () => undefined;
  const isReady = new Promise<void>((resolve) => (ready = resolve));
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (data: string) => {
    for (const line of data.split("\n").filter(Boolean)) {
      lines.push(`${at().padEnd(8)} ${line}`);
      if (line.startsWith("READY")) ready();
    }
  });
  await isReady;
  await sleep(300); // the child's own listen

  const keepAlive = new Agent({ keepAlive: true });
  await call({ path: "/stress/stats", agent: keepAlive }); // leaves one idle keep-alive socket open
  const inFlight = {
    "SSE stream": call({ path: "/stress/sse" }),
    "MCP stream (10 s of ticks)": call({ path: "/stress/mcp", method: "POST", body: JSON.stringify({ id: 7, params: { ticks: 200 } }) }),
    "slow request (2 s)": call({ path: "/stress/slow?ms=2000" }),
    "proxied to child (2 s)": call({ path: "/next/page?ms=2000" }),
    "upload 30 MB at 10 MB/s (3 s)": call({ path: "/stress/upload", method: "POST", size: 30 * 1048576, rate: 10 * 1048576 }),
  };
  const job = await call({ path: "/stress/job?ms=3000", method: "POST" });
  await sleep(500);

  const sigterm = performance.now();
  console.log(`# graceful shutdown: ${framework}   SIGTERM at ${at()}`);
  server.kill("SIGTERM");
  await sleep(200);
  const late = call({ path: "/stress/stats" });
  const [code, signal] = (await once(server, "exit")) as [number | null, string | null];
  const exitMs = Math.round(performance.now() - sigterm);

  console.log(`job queued: ${job}`);
  for (const [name, outcome] of Object.entries(inFlight)) console.log(`${name.padEnd(30)} ${await outcome}`);
  console.log(`${"new request 200 ms after".padEnd(30)} ${await late}`);
  console.log(`process exit code=${code} signal=${signal} ${exitMs} ms after SIGTERM`);
  console.log("server log:");
  for (const line of lines) console.log(`  ${line}`);
  keepAlive.destroy();
};
void main();
