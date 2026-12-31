// PROTOTYPE (ENG-8699), throwaway. Fastify with all real routes mounted through the adapter and the bridge.
import Fastify from "fastify";
import { bridge, passBodiesThrough } from "../fastify/web-bridge";
import { asWebHandler } from "../shared/web-handler";
import { realRoutes } from "./real-routes";

const imported = performance.now();
const app = Fastify({ logger: false, exposeHeadRoutes: false });
let count = 0;
void app.register(async (scope) => {
  passBodiesThrough(scope);
  for (const { paths, handlers } of realRoutes)
    for (const url of paths)
      for (const [method, handler] of handlers) {
        scope.route({ method, url, handler: bridge(asWebHandler(handler)) });
        count++;
      }
});
void app.listen({ port: Number(process.env.PORT), host: "127.0.0.1" }).then(() =>
  console.log(
    `READY fastify-real files=${realRoutes.length} registrations=${count} importMs=${Math.round(imported)} registerMs=${(performance.now() - imported).toFixed(1)} readyMs=${Math.round(performance.now())} rssMB=${Math.round(process.memoryUsage().rss / 1048576)}`
  )
);
