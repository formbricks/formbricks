// PROTOTYPE (ENG-8699), throwaway. Long-stream checks.   tsx stress/streams.ts <base-url> <label>
//   1. SSE: the client leaves; the stream's cancel() must run.
//   2. MCP-style POST stream: the client leaves; request.signal must abort so the handler stops working.
//   3. A stream that errors after its headers must not reach the client as a complete response
//      (honojs/node-server#442), with a slow client (the issue's repro), a fast one, and a tiny body.
//   4. 50 SSE clients connect and leave: nothing may stay behind.
import { type IncomingMessage, get, request as httpRequest } from "node:http";

const [base = "http://127.0.0.1:3211", label = "server"] = process.argv.slice(2);
const { hostname, port } = new URL(base);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stats = async (): Promise<Record<string, number>> => (await fetch(`${base}/stress/stats`)).json();
const say = (line: string) => console.log(line);

/** Open a stream, read `events` SSE events, then drop the connection. */
const openAndLeave = (path: string, events: number, body?: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname, port, path, method: body ? "POST" : "GET", agent: false, headers: body ? { "content-type": "application/json" } : {} },
      (res) => {
        let seen = 0;
        res.on("data", (data: Buffer) => {
          seen += data.toString().split("\n\n").length - 1;
          if (seen >= events) {
            req.destroy();
            resolve(seen);
          }
        });
        res.on("error", () => undefined);
      }
    );
    req.on("error", (error) => (req.destroyed ? undefined : reject(error)));
    req.end(body);
  });

const erroringStream = (megabytes: number, pauseMs: number): Promise<string> =>
  new Promise((resolve) => {
    get({ hostname, port, path: `/stress/stream-error?mb=${megabytes}`, agent: false }, (res: IncomingMessage) => {
      let tail = "";
      let bytes = 0;
      const report = (how: string) =>
        resolve(
          `status=${res.statusCode} ${how} complete=${res.complete} bytes=${bytes} tail="${tail.replace(/\.+/g, "…")}" => ` +
            (res.complete ? "BUG: a failed body looks complete" : "OK: the body is cut")
        );
      const read = () => {
        res.setEncoding("latin1");
        res.on("data", (chunk: string) => {
          bytes += chunk.length;
          tail = (tail + chunk).slice(-40);
        });
        res.on("end", () => report("end"));
        res.on("aborted", () => report("aborted"));
        res.on("error", () => report("error"));
        res.resume();
      };
      if (pauseMs) {
        res.pause(); // a slow client: the server fills the socket and waits on `drain`
        setTimeout(read, pauseMs);
      } else read();
    }).on("error", (error: NodeJS.ErrnoException) =>
      resolve(`no response at all: ${error.code ?? error.message} => OK: not a clean response`)
    );
  });

const main = async () => {
  say(`# long streams: ${label} (${base})`);
  const before = await stats();

  await openAndLeave("/stress/sse", 5);
  await sleep(400);
  let now = await stats();
  say(
    `1 SSE, client leaves after 5 events       streamsActive=${now.streamsActive} stoppedByCancel=${now.streamsStoppedByCancel - before.streamsStoppedByCancel} ` +
      (now.streamsActive === 0 ? "=> OK: handler stopped" : "=> BUG: handler still running")
  );

  await openAndLeave("/stress/mcp", 3, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { ticks: 60 } }));
  await sleep(600);
  now = await stats();
  const stoppedEarly = now.mcpStoppedBySignal - before.mcpStoppedBySignal;
  say(
    `2 MCP stream (60 ticks, 3 s), leaves at 3   after 0.6s: mcpActive=${now.mcpActive} stoppedBySignal=${stoppedEarly} ticksAfterDisconnect=${now.mcpTicksAfterDisconnect}`
  );
  await sleep(3200);
  now = await stats();
  say(
    `                                            after 3.8s: mcpActive=${now.mcpActive} ranToTheEnd=${now.mcpFinished - before.mcpFinished} ticksAfterDisconnect=${now.mcpTicksAfterDisconnect} ` +
      (stoppedEarly === 1 ? "=> OK: request.signal aborted" : "=> BUG: request.signal never aborted, the work ran on for nobody")
  );

  say(`3 error mid-stream, 4 MB, slow client (#442)  ${await erroringStream(4, 1000)}`);
  say(`  error mid-stream, 4 MB, fast client         ${await erroringStream(4, 0)}`);
  say(`  error mid-stream, 48 bytes                  ${await erroringStream(0, 0)}`);

  await Promise.all(Array.from({ length: 50 }, () => openAndLeave("/stress/sse", 3)));
  await sleep(500);
  now = await stats();
  say(`4 50 SSE clients connect and leave         streamsActive=${now.streamsActive} sockets=${now.sockets} rss=${now.rssMB}MB`);
};
void main();
