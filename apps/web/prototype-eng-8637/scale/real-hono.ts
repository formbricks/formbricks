// PROTOTYPE (ENG-8699), throwaway. Hono with all real routes mounted through the shared adapter.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { asWebHandler } from "../shared/web-handler";
import { realRoutes } from "./real-routes";

const imported = performance.now();
const app = new Hono();
let count = 0;
for (const { paths, handlers } of realRoutes)
  for (const path of paths)
    for (const [method, handler] of handlers) {
      app.on(method, path, (c) => asWebHandler(handler)(c.req.raw, c.req.param() as Record<string, string>));
      count++;
    }
const registered = performance.now();
serve({ fetch: app.fetch, port: Number(process.env.PORT), hostname: "127.0.0.1" }, () =>
  console.log(
    `READY hono-real files=${realRoutes.length} registrations=${count} importMs=${Math.round(imported)} registerMs=${(registered - imported).toFixed(1)} readyMs=${Math.round(performance.now())} rssMB=${Math.round(process.memoryUsage().rss / 1048576)}`
  )
);
