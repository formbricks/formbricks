/* eslint-disable @typescript-eslint/no-require-imports */
// PROTOTYPE (ENG-8699), throwaway.   tsx scale/run.ts <hono|fastify> <plain|otel|sentry>
// Mounts the 590 generated registrations (395 real route patterns, stand-in handlers) and reports
//   plain   registration time, time to ready, first request, a small latency loop
//   otel    the server spans OpenTelemetry records: name and http.route
//   sentry  the transaction names Sentry would send (nothing leaves the machine: the transport is a stub)
import { Agent, type Server, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";

const framework = process.argv[2] === "fastify" ? "fastify" : "hono";
const mode = (process.argv[3] ?? "plain") as "plain" | "otel" | "sentry";
const now = () => performance.now();
const say = (line: string) => console.log(line);

// --- telemetry first: both SDKs must be set up before the framework is loaded -------------------------
type TSpan = { name: string; kind: number; attributes: Record<string, unknown> };
let finishedSpans: () => TSpan[] = () => [];
let fastifyOtelPlugin: unknown;
let Sentry: typeof import("@sentry/node") | undefined;
const sentryEvents: string[] = [];

if (mode === "otel") {
  const { NodeSDK } = require("@opentelemetry/sdk-node");
  const { InMemorySpanExporter, SimpleSpanProcessor } = require("@opentelemetry/sdk-trace-base");
  const { HttpInstrumentation } = require("@opentelemetry/instrumentation-http");
  const exporter = new InMemorySpanExporter();
  const instrumentations = [new HttpInstrumentation()];
  if (framework === "fastify") {
    const { FastifyOtelInstrumentation } = require("@fastify/otel");
    const fastifyOtel = new FastifyOtelInstrumentation();
    instrumentations.push(fastifyOtel);
    fastifyOtelPlugin = fastifyOtel.plugin();
  }
  new NodeSDK({ spanProcessors: [new SimpleSpanProcessor(exporter)], instrumentations }).start();
  finishedSpans = () => exporter.getFinishedSpans();
}
if (mode === "sentry") {
  Sentry = require("@sentry/node") as typeof import("@sentry/node");
  Sentry.init({
    dsn: "https://public@sentry.invalid/1",
    tracesSampleRate: 1,
    transport: () => ({ send: async () => ({}), flush: async () => true }),
    beforeSendTransaction: (event) => {
      sentryEvents.push(`transaction "${event.transaction}" source=${event.transaction_info?.source}`);
      return null;
    },
    beforeSend: (event) => {
      sentryEvents.push(`error       "${event.transaction}" ${event.exception?.values?.[0]?.value}`);
      return null;
    },
  });
}

// --- the app ---------------------------------------------------------------------------------------
const build = async (): Promise<{ server: Server; close: () => Promise<unknown>; timings: string }> => {
  const t0 = now();
  if (framework === "hono") {
    const { Hono } = require("hono") as typeof import("hono");
    const { serve } = require("@hono/node-server") as typeof import("@hono/node-server");
    const { mount } = require("./generated/hono-routes") as typeof import("./generated/hono-routes");
    const t1 = now();
    const app = new Hono();
    if (mode === "otel") {
      // As documented, the middleware names every span after its own mount path ("GET /*"):
      // `routePath(c)` is the middleware's route. HONO_OTEL_GETROUTE=1 hands it the matched route instead.
      const { routePath } = require("hono/route") as typeof import("hono/route");
      const getRoute = (c: import("hono").Context) => routePath(c, -1);
      app.use(
        require("@hono/otel").httpInstrumentationMiddleware(
          process.env.HONO_OTEL_GETROUTE ? { getRoute, spanNameFactory: (c: import("hono").Context) => `${c.req.method} ${getRoute(c)}` } : {}
        )
      );
    }
    if (Sentry) Sentry.setupHonoErrorHandler(app as never);
    mount(app);
    const t2 = now();
    const server = await new Promise<Server>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s as Server));
    });
    return {
      server,
      close: () => new Promise((resolve) => server.close(resolve)),
      timings: `load=${(t1 - t0).toFixed(0)}ms register=${(t2 - t1).toFixed(1)}ms listen=${(now() - t2).toFixed(1)}ms (router is built on the first request)`,
    };
  }
  const Fastify = (require("fastify") as typeof import("fastify")).default;
  const { passBodiesThrough } = require("../fastify/web-bridge") as typeof import("../fastify/web-bridge");
  const { mount } = require("./generated/fastify-routes") as typeof import("./generated/fastify-routes");
  const t1 = now();
  const app = Fastify({ logger: false, exposeHeadRoutes: false });
  if (fastifyOtelPlugin) await app.register(fastifyOtelPlugin as never);
  if (Sentry) Sentry.setupFastifyErrorHandler(app as never);
  void app.register(async (scope) => {
    passBodiesThrough(scope);
    mount(scope);
  });
  await app.ready();
  const t2 = now();
  await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    server: app.server,
    close: () => app.close(),
    timings: `load=${(t1 - t0).toFixed(0)}ms register+ready=${(t2 - t1).toFixed(1)}ms listen=${(now() - t2).toFixed(1)}ms`,
  };
};

const main = async () => {
  const { server, close, timings } = await build();
  const port = (server.address() as AddressInfo).port;
  const agent = new Agent({ keepAlive: true });
  const call = (path: string, method = "GET"): Promise<{ status: number; body: string; ms: number }> =>
    new Promise((resolve, reject) => {
      const started = now();
      httpRequest({ hostname: "127.0.0.1", port, path, method, agent }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: body.slice(0, 90), ms: now() - started }));
      })
        .on("error", reject)
        .end();
    });

  const probes: [string, string][] = [
    ["GET", "/api/v3/surveys/clsurvey123"],
    ["PATCH", "/api/v3/surveys/clsurvey123"],
    ["GET", "/storage/clws1/public/a/b/photo.png"],
    ["POST", "/api/auth/sign-in/email"],
    ["GET", "/api/v3/feedbackRecords"],
    ["GET", "/api/v3/feedbackRecords/abc/def"],
    ["GET", "/api/v3/nope/clsurvey123"],
    ["GET", "/api/v3/surveys/clsurvey123?boom=1"],
  ];

  say(`# scale: ${framework}, ${mode}`);
  if (mode === "plain") {
    say(`start-up        ${timings}`);
    const first = await call(probes[0][1]);
    say(`first request   ${first.ms.toFixed(1)}ms -> ${first.status} ${first.body}`);
    for (const [method, path] of probes.slice(1, 7)) {
      const r = await call(path, method);
      say(`${method.padEnd(6)}${path.padEnd(40)} ${r.status} ${r.body}`);
    }
    for (const path of ["/api/v3/surveys/clsurvey123", "/storage/clws1/public/a/b/photo.png"]) {
      const times: number[] = [];
      for (let i = 0; i < 4000; i++) times.push((await call(path)).ms);
      times.sort((a, b) => a - b);
      say(`4000x GET ${path.padEnd(38)} p50=${times[2000].toFixed(3)}ms p95=${times[3800].toFixed(3)}ms`);
    }
    say(`rss             ${Math.round(process.memoryUsage().rss / 1048576)}MB`);
  } else {
    for (const [method, path] of probes) {
      const before = mode === "otel" ? finishedSpans().length : sentryEvents.length;
      const r = await call(path, method);
      await new Promise((resolve) => setTimeout(resolve, 120));
      say(`${method} ${path} -> ${r.status}`);
      if (mode === "otel") {
        for (const span of finishedSpans().slice(before)) {
          const a = span.attributes;
          say(`    span kind=${span.kind} name="${span.name}" http.route=${JSON.stringify(a["http.route"])} url.path=${JSON.stringify(a["url.path"] ?? a["http.target"])}`);
        }
        if (finishedSpans().length === before) say("    (no span)");
      } else {
        for (const event of sentryEvents.slice(before)) say(`    ${event}`);
        if (sentryEvents.length === before) say("    (no event)");
      }
    }
  }
  agent.destroy();
  await close();
  process.exit(0);
};
void main();
