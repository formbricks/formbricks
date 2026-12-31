// PROTOTYPE (ENG-8637), throwaway. Fastify server: the languages app plus the Better Auth mount.
import { GET as authGET, POST as authPOST } from "@/app/api/auth/[...all]/route";
import { asWebHandler } from "../shared/web-handler";
import { buildApp } from "./app";
import { bridge, passBodiesThrough } from "./web-bridge";

const app = buildApp();

// Better Auth. Its Fastify guide rebuilds the body with `JSON.stringify(request.body)`; that loses
// form-encoded bodies (SAML, OAuth form_post) and the app's own body limit, so the raw stream is bridged instead.
void app.register(async (scope) => {
  passBodiesThrough(scope);
  scope.get("/api/auth/*", bridge(asWebHandler(authGET)));
  scope.post("/api/auth/*", bridge(asWebHandler(authPOST)));
});

const port = Number(process.env.PORT ?? 3202);
void app.listen({ port, host: "127.0.0.1" }).then(() => {
  const rss = Math.round(process.memoryUsage().rss / 1048576);
  console.log(`READY fastify port=${port} startMs=${Math.round(performance.now())} rssMB=${rss}`);
});
