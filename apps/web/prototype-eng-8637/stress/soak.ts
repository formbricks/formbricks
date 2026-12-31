// PROTOTYPE (ENG-8699), throwaway. Upload soak client.   tsx stress/soak.ts <base-url> <label>
// Large streamed uploads, client aborts mid-stream, and over-limit rejections with two kinds of client:
//   duplex          reads the response while it sends and stops sending on an early answer (curl, undici)
//   send-then-read  sends the whole body first, then reads (browsers; honojs/node-server#435's client)
import { request as httpRequest } from "node:http";
import { execFile } from "node:child_process";
import { join } from "node:path";

const [base = "http://127.0.0.1:3211", label = "server"] = process.argv.slice(2);
const { hostname, port } = new URL(base);
const MB = 1024 * 1024;
const CHUNK = Buffer.alloc(64 * 1024, 0x61);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type TStats = Record<string, number>;
const stats = async (): Promise<TStats> => (await fetch(`${base}/stress/stats`)).json() as Promise<TStats>;

type TOutcome = { status?: number; error?: string; sentMB: number; ms: number; body?: string };

/** Send `size` bytes at `rate` bytes/s (0: as fast as it goes), 64 KiB at a time, honouring back-pressure. */
const pump = async (
  write: (chunk: Buffer) => boolean,
  waitDrain: () => Promise<void>,
  size: number,
  rate: number,
  stop: () => boolean,
  onProgress: (sent: number) => void
): Promise<void> => {
  const started = performance.now();
  for (let sent = 0; sent < size && !stop(); ) {
    const chunk = sent + CHUNK.length > size ? CHUNK.subarray(0, size - sent) : CHUNK;
    const ok = write(chunk);
    sent += chunk.length;
    onProgress(sent);
    if (!ok) await waitDrain();
    if (rate) {
      const ahead = (sent / rate) * 1000 - (performance.now() - started);
      if (ahead > 5) await sleep(ahead);
    }
  }
};

type TUpload = { path: string; size: number; chunked?: boolean; abortAt?: number; rate?: number };

const duplex = ({ path, size, chunked, abortAt, rate = 0 }: TUpload): Promise<TOutcome> =>
  new Promise((resolve) => {
    const started = performance.now();
    let sent = 0;
    let settled = false;
    const done = (outcome: Partial<TOutcome>) => {
      if (settled) return;
      settled = true;
      resolve({ sentMB: Math.round(sent / MB), ms: Math.round(performance.now() - started), ...outcome });
      req.destroy();
    };
    const req = httpRequest({
      hostname,
      port,
      path,
      method: "POST",
      agent: false,
      headers: { "content-type": "application/octet-stream", ...(chunked ? {} : { "content-length": size }) },
    });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (data) => (body += data));
      res.on("end", () => done({ status: res.statusCode, body: body.slice(0, 80) }));
    });
    req.on("error", (error: NodeJS.ErrnoException) => done({ error: error.code ?? error.message }));
    setTimeout(() => done({ error: "HANG 30s" }), 30_000).unref();
    void pump(
      (chunk) => req.write(chunk),
      () => new Promise((r) => req.once("drain", r)),
      size,
      rate,
      () => settled || (abortAt !== undefined && sent >= abortAt),
      (n) => (sent = n)
    ).then(() => {
      if (abortAt !== undefined) {
        req.destroy(); // the client goes away mid-body
        done({ error: "client aborted" });
      } else if (!settled) req.end();
    });
  });

const sendThenRead = ({ path, size, chunked, rate = 0 }: TUpload): Promise<TOutcome> =>
  new Promise((resolve) => {
    execFile(
      "python3",
      [join(__dirname, "send_then_read.py"), hostname, port, path, String(size), chunked ? "1" : "0", String(rate)],
      (_error, stdout) => {
        const r = JSON.parse(stdout) as { status?: number; sendError?: string; readError?: string; sentMB: number; sendMs: number };
        const notes = [r.sendError && `send ${r.sendError}`, r.readError && `read ${r.readError}`, !r.status && !r.readError && "connection closed, no response"];
        resolve({ status: r.status ?? undefined, error: notes.filter(Boolean).join("; ") || undefined, sentMB: r.sentMB, ms: r.sendMs });
      }
    );
  });

const show = (o: TOutcome): string =>
  `${o.status ?? "-"}${o.error ? ` [${o.error}]` : ""} sent=${o.sentMB}MB ${o.ms}ms`;

const main = async () => {
  const out: string[] = [];
  const say = (line: string) => (out.push(line), console.log(line));
  let peak = 0;
  const sampler = setInterval(() => void stats().then((s) => (peak = Math.max(peak, s.rssMB))).catch(() => 0), 150);

  const before = await stats();
  say(`# upload soak: ${label} (${base})`);
  say(`start            rss=${before.rssMB}MB sockets=${before.sockets}`);

  // 1. Large uploads: 6 x 400 MB one after another, then 4 x 400 MB chunked at once.
  let started = performance.now();
  const sequential: TOutcome[] = [];
  for (let i = 0; i < 6; i++) sequential.push(await duplex({ path: "/stress/upload", size: 400 * MB }));
  const seqMs = performance.now() - started;
  await sleep(300);
  say(
    `6x400MB serial   statuses=${sequential.map((o) => o.status ?? o.error).join(",")} bodies=${sequential[0].body} ` +
      `${Math.round((2400 / seqMs) * 1000)}MB/s peakRss=${peak}MB`
  );
  started = performance.now();
  const parallel = await Promise.all(
    Array.from({ length: 4 }, () => duplex({ path: "/stress/upload", size: 400 * MB, chunked: true }))
  );
  await sleep(300);
  say(
    `4x400MB parallel statuses=${parallel.map((o) => o.status ?? o.error).join(",")} chunked ` +
      `${Math.round((1600 / (performance.now() - started)) * 1000)}MB/s peakRss=${peak}MB`
  );

  // 2. Ten clients that leave after 50 MB of a declared 400 MB.
  const aborted = await Promise.all(
    Array.from({ length: 10 }, () => duplex({ path: "/stress/upload", size: 400 * MB, abortAt: 50 * MB }))
  );
  await sleep(700);
  const afterAbort = await stats();
  say(
    `10 aborts@50MB   client=${aborted[0].error} serverSawFailed=${afterAbort.uploadsFailed - before.uploadsFailed}/10 ` +
      `uploadsActive=${afterAbort.uploadsActive} sockets=${afterAbort.sockets} rss=${afterAbort.rssMB}MB`
  );

  // 3. Over the limit (10 MB).
  const limit = `/stress/upload?limit=${10 * MB}`;
  const cases: [string, () => Promise<TOutcome>][] = [
    ["CL 300MB, duplex", () => duplex({ path: limit, size: 300 * MB })],
    ["CL 300MB, send-then-read", () => sendThenRead({ path: limit, size: 300 * MB })],
    ["CL 300MB, send-then-read, body touched", () => sendThenRead({ path: `${limit}&touch=1`, size: 300 * MB })],
    ["CL 13MB, send-then-read", () => sendThenRead({ path: limit, size: 13 * MB })],
    ["CL 13MB, send-then-read, body touched", () => sendThenRead({ path: `${limit}&touch=1`, size: 13 * MB })],
    ["CL 60MB at 20MB/s, send-then-read", () => sendThenRead({ path: limit, size: 60 * MB, rate: 20 * MB })],
    [
      "CL 60MB at 20MB/s, send-then-read, body touched",
      () => sendThenRead({ path: `${limit}&touch=1`, size: 60 * MB, rate: 20 * MB }),
    ],
    ["chunked 300MB, duplex", () => duplex({ path: limit, size: 300 * MB, chunked: true })],
    ["chunked 300MB, send-then-read", () => sendThenRead({ path: limit, size: 300 * MB, chunked: true })],
    [
      "chunked 60MB at 20MB/s, send-then-read",
      () => sendThenRead({ path: limit, size: 60 * MB, chunked: true, rate: 20 * MB }),
    ],
    ["hono bodyLimit(): CL 13MB, send-then-read", () => sendThenRead({ path: "/stress/upload-bodylimit", size: 13 * MB })],
    [
      "hono bodyLimit(): CL 60MB at 20MB/s, send-then-read",
      () => sendThenRead({ path: "/stress/upload-bodylimit", size: 60 * MB, rate: 20 * MB }),
    ],
  ];
  say("over the 10MB limit (expected: 413):");
  for (const [name, run] of cases) say(`  ${name.padEnd(50)} ${show(await run())}`);

  // 4. Settle.
  await sleep(2500);
  clearInterval(sampler);
  const end = await stats();
  say(
    `end              rss=${end.rssMB}MB heap=${end.heapMB}MB external=${end.externalMB}MB peakRss=${peak}MB ` +
      `sockets=${end.sockets} uploadsActive=${end.uploadsActive} done=${end.uploadsDone} failed=${end.uploadsFailed} rejected=${end.uploadsRejected}`
  );
};
void main();
