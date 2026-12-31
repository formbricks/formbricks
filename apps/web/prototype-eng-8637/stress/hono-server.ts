// PROTOTYPE (ENG-8699), throwaway. Hono: the stress handlers, mounted as they are.
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createServer } from "node:http";
import { mcp, slow, sse, stats, streamError, upload } from "./handlers";
import { addJob, installShutdown, isNextPath, proxyToNext, startSiblings } from "./lifecycle";

const app = new Hono();
app.post("/stress/upload", (c) => upload(c.req.raw));
// The exact shape of honojs/node-server#435: Hono's own bodyLimit() in front.
app.post("/stress/upload-bodylimit", bodyLimit({ maxSize: 10 * 1024 * 1024 }), (c) => upload(c.req.raw));
app.get("/stress/sse", (c) => sse(c.req.raw));
app.post("/stress/mcp", (c) => mcp(c.req.raw));
app.get("/stress/stream-error", (c) => streamError(c.req.raw));
app.get("/stress/slow", (c) => slow(c.req.raw));
app.post("/stress/job", (c) => addJob(Number(c.req.query("ms") ?? 1000)));
app.get("/stress/stats", async () => stats(await new Promise<number>((r) => server.getConnections((_e, n) => r(n)))));

const api = getRequestListener(app.fetch);
const server = createServer((req, res) => (isNextPath(req.url) ? proxyToNext(req, res) : void api(req, res)));

const main = async () => {
  await startSiblings("hono");
  installShutdown(server, () => new Promise((resolve) => server.close(resolve)));
  server.listen(Number(process.env.PORT ?? 3211), "127.0.0.1", () => console.log("READY hono"));
};
void main();
