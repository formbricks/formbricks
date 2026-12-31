/* eslint-disable @typescript-eslint/no-require-imports -- The standalone image loads this bootstrap as CommonJS. */
// Use the same router initialization as Next's generated standalone entry point, while owning the
// HTTP/worker shutdown sequence. Recheck this adapter whenever the pinned Next version changes.
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { shutdown } = require("./shutdown.js");

const dir = __dirname;
const config = JSON.parse(readFileSync(join(dir, ".next/required-server-files.json"), "utf8")).config;
// eslint-disable-next-line turbo/no-undeclared-env-vars -- Next's generated standalone entry point sets this at runtime too.
process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config);
const { getRequestHandlers } = require("next/dist/server/lib/start-server");
const port = Number.parseInt(process.env.PORT || "3000", 10);
const hostname = process.env.HOSTNAME || "0.0.0.0";
const socketPath = process.env.FORMBRICKS_NEXT_SOCKET;
const state = (globalThis.formbricksServerLifecycle ??= { draining: false });
let handlers;
let stopping;
const server = createServer((request, response) => {
  if (state.draining) {
    response.writeHead(503, { Connection: "close" });
    response.end();
    return;
  }
  handlers.requestHandler(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});

const closeServer = () =>
  new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

// Signals can arrive while instrumentation is starting workers, before Next has returned handlers.
const stop = (exitCode = 0) => {
  state.draining = true;
  stopping ??= (async () => {
    await initialization.catch(() => undefined);
    await shutdown({
      closeHttp: () => (server.listening ? closeServer() : Promise.resolve()),
      closeWorkers: async () => {
        // Draining already stops new safety-net ticks; this waits out a drain one of them started.
        await globalThis.formbricksAuthzedOutboxSafetyNet?.close();
        await globalThis.formbricksJobsRuntimeInitializing?.catch(() => undefined);
        await globalThis.formbricksJobsRuntime?.close();
        await globalThis.formbricksOnlinePauseDelivery?.close();
      },
      closeApp: () => handlers?.server.close(),
    });
  })().then(
    () => process.exit(exitCode),
    () => process.exit(1)
  );
};
// The API server holds the other end of this channel. It closing means the API server is gone, and
// half an application must not keep running.
if (socketPath && process.channel) process.once("disconnect", () => stop(1));
process.once("SIGTERM", () => stop());
process.once("SIGINT", () => stop());
const initialization = Promise.resolve().then(async () => {
  handlers = await getRequestHandlers({
    dir,
    port,
    isDev: false,
    server,
    hostname,
    onDevServerCleanup: undefined,
  });
  if (state.draining) return;
  server.on("upgrade", handlers.upgradeHandler);
  // Behind the API server (split mode) Next.js is reached on a Unix socket only: nothing outside the
  // container, or another container in the pod, can open it (ADR 0130).
  if (socketPath) server.listen(socketPath);
  else server.listen(port, hostname);
});
initialization.catch(() => stop(1));
