// PROTOTYPE (ENG-8637), throwaway. Hono server: the languages app plus the Better Auth mount.
import { serve } from "@hono/node-server";
import { GET as authGET, POST as authPOST } from "@/app/api/auth/[...all]/route";
import { asWebHandler } from "../shared/web-handler";
import { app } from "./app";

// Better Auth: Hono hands over the Web Request as it is (better-auth.com/docs/integrations/hono).
// The mount is the app's own catch-all (body limit, SSO mapping, observability), not bare `auth.handler`.
app.get("/api/auth/*", (c) => asWebHandler(authGET)(c.req.raw));
app.post("/api/auth/*", (c) => asWebHandler(authPOST)(c.req.raw));

const port = Number(process.env.PORT ?? 3201);
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  const rss = Math.round(process.memoryUsage().rss / 1048576);
  console.log(`READY hono port=${port} startMs=${Math.round(performance.now())} rssMB=${rss}`);
});
