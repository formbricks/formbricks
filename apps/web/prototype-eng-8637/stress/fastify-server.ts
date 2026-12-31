// PROTOTYPE (ENG-8699), throwaway. Fastify: the same stress handlers behind the Web bridge.
import Fastify from "fastify";
import { createServer } from "node:http";
import { bridge, passBodiesThrough } from "../fastify/web-bridge";
import { mcp, slow, sse, stats, streamError, upload } from "./handlers";
import { addJob, installShutdown, isNextPath, proxyToNext, startSiblings } from "./lifecycle";

const app = Fastify({
  logger: false,
  serverFactory: (handler) =>
    createServer((req, res) => (isNextPath(req.url) ? proxyToNext(req, res) : handler(req, res))),
});

void app.register(async (scope) => {
  passBodiesThrough(scope);
  scope.post("/stress/upload", bridge(upload));
  scope.get("/stress/sse", bridge(async (request) => sse(request)));
  scope.post("/stress/mcp", bridge(mcp));
  scope.get("/stress/stream-error", bridge(async (request) => streamError(request)));
  scope.get("/stress/slow", bridge(slow));
  scope.post("/stress/job", bridge((request) => addJob(Number(new URL(request.url).searchParams.get("ms") ?? 1000))));
  scope.get(
    "/stress/stats",
    bridge(async () => stats(await new Promise<number>((r) => app.server.getConnections((_e, n) => r(n)))))
  );
});

const main = async () => {
  await startSiblings("fastify");
  installShutdown(app.server, () => app.close());
  await app.listen({ port: Number(process.env.PORT ?? 3212), host: "127.0.0.1" });
  console.log("READY fastify");
};
void main();
