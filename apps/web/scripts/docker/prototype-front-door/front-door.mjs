#!/usr/bin/env node
// PROTOTYPE (ENG-8638) — throwaway, never merged. Answers: does everything the UI needs survive when a
// separate Node server owns the public port and proxies to Next standalone in the same container?
//
// Plain node:http on purpose: zero dependencies, and http.request({ socketPath }) is all a proxy to a
// Unix socket needs. No framework is implied by this file.
//
//   node front-door.mjs            (cwd = the assembled standalone root, same as start.sh)
//
// Env (PORT, HOSTNAME, NODE_OPTIONS keep their meaning):
//   FRONT_DOOR_UPSTREAM        socket (default) | port
//   FRONT_DOOR_SOCKET          default /tmp/formbricks-next-<pid>.sock
//   FRONT_DOOR_UPSTREAM_PORT   default 3001 (port mode)
//   FRONT_DOOR_NEXT_ENTRY      default apps/web/online-server.js (custom server); server.js = plain standalone
//   FRONT_DOOR_FILL_FORWARDED  1 (default): fill x-forwarded-* only when ABSENT, as Next does itself. 0: pass through.
//   FRONT_DOOR_KILL_DEADLINE_MS default 30000: SIGKILL the child this long after forwarding SIGTERM
//   KEEP_ALIVE_TIMEOUT         public keep-alive in ms (Cloud sets 65000; Node default 5000)
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";

const port = Number.parseInt(process.env.PORT || "3000", 10);
const hostname = process.env.HOSTNAME || "0.0.0.0";
const useSocket = (process.env.FRONT_DOOR_UPSTREAM || "socket") === "socket";
const socketPath = process.env.FRONT_DOOR_SOCKET || `/tmp/formbricks-next-${process.pid}.sock`;
const upstreamPort = Number(process.env.FRONT_DOOR_UPSTREAM_PORT || 3001);
const entry = process.env.FRONT_DOOR_NEXT_ENTRY || "apps/web/online-server.js";
const fillForwarded = process.env.FRONT_DOOR_FILL_FORWARDED !== "0";
const killDeadlineMs = Number(process.env.FRONT_DOOR_KILL_DEADLINE_MS || 30_000);
const keepAliveTimeout = Number(process.env.KEEP_ALIVE_TIMEOUT || 5000);
const basePath = process.env.BASE_PATH || "";

const target = useSocket ? { socketPath } : { host: "127.0.0.1", port: upstreamPort };
const agent = new http.Agent({ keepAlive: true });
const log = (msg, extra = {}) => console.log(JSON.stringify({ frontDoor: msg, ...extra }));

// ---------------------------------------------------------------------------------------------- child
if (useSocket) rmSync(socketPath, { force: true });
const child = spawn(process.execPath, [entry], {
  stdio: "inherit", // both processes log unprefixed to the same stdout/stderr
  env: useSocket
    ? { ...process.env, NEXT_LISTEN_SOCKET: socketPath } // PORT/HOSTNAME untouched: Next still derives its origin from them
    : { ...process.env, PORT: String(upstreamPort), HOSTNAME: "127.0.0.1" },
});
let stopping = false;
let childAlive = true;
child.on("exit", (code, signal) => {
  childAlive = false;
  log("child exited", { code, signal, stopping });
  if (useSocket) rmSync(socketPath, { force: true });
  // Either process dying ends the container. A clean stop mirrors the child's code; a crash is non-zero.
  // A child killed by a signal (the SIGKILL deadline included) has code null: report 128+9 like a shell would.
  process.exit(stopping ? (code ?? 137) : code || 1);
});

// ---------------------------------------------------------------------------------------------- proxy
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection"]);
const stripHop = (raw) => {
  const out = [];
  for (let i = 0; i < raw.length; i += 2)
    if (!HOP_BY_HOP.has(raw[i].toLowerCase())) out.push(raw[i], raw[i + 1]);
  return out;
};
// Next fills these from the TCP socket when they are absent (base-server.js). Behind a Unix socket there is
// no remote address, so the front door must do the same or a directly-exposed instance loses its client IP.
// Fill only when absent: appending to an existing X-Forwarded-For would shift TRUSTED_PROXY_HOP_COUNT by one.
const withForwarded = (req, headers) => {
  if (!fillForwarded) return headers;
  const h = req.headers;
  if (h["x-forwarded-for"] === undefined) headers.push("x-forwarded-for", req.socket.remoteAddress ?? "");
  if (h["x-forwarded-host"] === undefined && h.host) headers.push("x-forwarded-host", h.host);
  if (h["x-forwarded-port"] === undefined) headers.push("x-forwarded-port", String(port));
  if (h["x-forwarded-proto"] === undefined) headers.push("x-forwarded-proto", "http");
  return headers;
};

const proxy = (req, res) => {
  const upstream = http.request(
    {
      ...target,
      agent,
      method: req.method,
      path: req.url,
      headers: withForwarded(req, stripHop(req.rawHeaders)),
    },
    (upRes) => {
      res.writeHead(upRes.statusCode, upRes.statusMessage, stripHop(upRes.rawHeaders));
      res.flushHeaders(); // streaming responses (RSC, SSE) must not wait for the first body chunk
      upRes.pipe(res);
      upRes.on("error", () => res.destroy());
    }
  );
  upstream.on("error", (error) => {
    log("upstream error", { url: req.url, code: error.code });
    if (res.headersSent) res.destroy();
    else res.writeHead(502, { connection: "close" }).end();
  });
  res.on("close", () => res.writableFinished || upstream.destroy()); // client went away: stop the render
  // Node holds request headers back until the first body byte. Without this flush Next cannot answer early
  // (413 on a declared-oversize body, 411, Expect handling) while the client is still waiting to send.
  upstream.flushHeaders();
  req.pipe(upstream); // no buffering: backpressure reaches the client socket
};

const server = http.createServer((req, res) => {
  // Liveness is the front door's own. Readiness today reads Next-process globals (draining, jobs runtime),
  // so the prototype asks Next; see the findings.
  if (req.url === `${basePath}/health`) {
    res.writeHead(childAlive && !stopping ? 200 : 503, { "content-type": "application/json" });
    return res.end(JSON.stringify({ status: childAlive && !stopping ? "ok" : "stopping" }));
  }
  if (stopping && req.url === `${basePath}/health/ready`) {
    res.writeHead(503, { "content-type": "application/json" });
    return res.end(JSON.stringify({ status: "not_ready" }));
  }
  proxy(req, res);
});
server.keepAliveTimeout = keepAliveTimeout;
server.on("upgrade", (req, socket, head) => {
  const up = net.connect(useSocket ? { path: socketPath } : target, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2)
      lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head.length) up.write(head);
    up.pipe(socket).pipe(up);
  });
  up.on("error", () => socket.destroy());
  socket.on("error", () => up.destroy());
});

// -------------------------------------------------------------------------------------------- startup
const upstreamListening = () =>
  new Promise((resolve) => {
    const s = net.connect(useSocket ? { path: socketPath } : target);
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
const started = Date.now();
while (!(await upstreamListening())) {
  if (Date.now() - started > 120_000) {
    log("next did not start listening in 120 s");
    child.kill("SIGKILL");
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 50));
}
// The public port opens only now, so an orchestrator never routes to a front door with no Next behind it.
if (!stopping) {
  server.listen(port, hostname, () =>
    log("listening", {
      port,
      hostname,
      upstream: useSocket ? socketPath : `127.0.0.1:${upstreamPort}`,
      entry,
      waitedMs: Date.now() - started,
    })
  );
}

// ------------------------------------------------------------------------------------------- shutdown
const stop = (signal) => {
  if (stopping) return;
  stopping = true;
  log("stopping", { signal });
  // Stop accepting, let in-flight requests finish through the still-open upstream connections.
  // Once our own in-flight requests are done, drop the idle keep-alive sockets to Next: its server.close()
  // otherwise waits out their 5 s keep-alive, which made SIGTERM take 9 s instead of 3 s.
  if (server.listening) server.close(() => agent.destroy());
  else agent.destroy();
  server.closeIdleConnections();
  child.kill(signal); // Next drains its own HTTP, then workers, then exits; our exit follows from child 'exit'
  setTimeout(() => {
    log("deadline passed, SIGKILL", { killDeadlineMs });
    child.kill("SIGKILL");
  }, killDeadlineMs).unref();
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
