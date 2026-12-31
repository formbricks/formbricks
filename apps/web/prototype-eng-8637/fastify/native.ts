// PROTOTYPE (ENG-8637), throwaway. The same two endpoints written the Fastify way, to price "native":
// session in a preHandler hook, Zod through a validator compiler, errors through setErrorHandler.
//
// What this does NOT do, and `withV3ApiWrapper` does (each would be re-implemented as a hook, or the
// wrapper split into framework-neutral steps): cross-origin refusal, non-JSON refusal (415), rate limit,
// body size limit while reading, array budget, concurrency slots, audit log, 5xx reporting, the
// authorization surface, X-Request-Id passthrough. The operations still return a Web `Response`
// (MCP calls them without any HTTP framework), so even a native handler ends in `reply.send(response)`.
import { type FastifyPluginAsync } from "fastify";
import { ZodError, type ZodType } from "zod";
import { logger } from "@formbricks/logger";
import { createLanguageOperation } from "@/app/api/internal/languages/lib/operations";
import { ZLanguageCreateBody, ZLanguageWorkspaceQuery } from "@/app/api/internal/languages/schemas";
import { formatZodIssues } from "@/app/api/v3/lib/api-wrapper-input";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemBadRequest, problemUnauthorized } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getSession } from "@/modules/auth/lib/session";
import { enterRequestScope, flushAfter } from "../shared/request-context";
import { listLanguagesForManager } from "./list-languages";
import { toWebHeaders } from "./web-bridge";

declare module "fastify" {
  interface FastifyRequest {
    authentication: TV3Authentication;
  }
}

const PATH = "/api/internal/languages-native";

export const nativeLanguagesRoutes: FastifyPluginAsync = async (app) => {
  // `headers()` and `after()` for everything below: the scope wraps the rest of the request's lifecycle.
  app.addHook("onRequest", (request, reply, done) => {
    enterRequestScope(toWebHeaders(request), (scope) => {
      reply.raw.once("finish", () => flushAfter(scope));
      done();
    });
  });

  // Zod instead of Ajv: the route's `schema` entries are the Zod schemas the Next route already uses.
  app.setValidatorCompiler<ZodType>(({ schema }) => (data) => {
    const result = schema.safeParse(data);
    return result.success ? { value: result.data } : { error: result.error };
  });

  app.setErrorHandler((error, request, reply) => {
    const requestId = String(request.id);
    const validation = error as { validationContext?: string; cause?: unknown } & ZodError;
    if (validation.validationContext) {
      const zodError = error instanceof ZodError ? error : (validation.cause as ZodError);
      const where = validation.validationContext === "querystring" ? "query" : validation.validationContext;
      return reply.send(
        problemBadRequest(requestId, `Invalid ${where === "body" ? "request body" : "query parameters"}`, {
          instance: PATH,
          invalid_params: formatZodIssues(zodError, where),
        })
      );
    }
    return reply.send(
      mapV3ThrownError(error, { log: logger.withContext({ requestId }), requestId, instance: PATH })
    );
  });

  app.addHook("preHandler", async (request, reply) => {
    const session = await getSession();
    if (!session?.user?.id) {
      return reply.send(problemUnauthorized(String(request.id), "Session required", PATH));
    }
    request.authentication = session;
  });

  app.get<{ Querystring: { workspaceId: string } }>(
    PATH,
    { schema: { querystring: ZLanguageWorkspaceQuery } },
    async (request, reply) =>
      reply.send(
        await listLanguagesForManager({
          authentication: request.authentication,
          workspaceId: request.query.workspaceId,
          requestId: String(request.id),
          instance: PATH,
        })
      )
  );

  app.post<{ Querystring: { workspaceId: string }; Body: { code: string; alias: string | null } }>(
    PATH,
    { schema: { querystring: ZLanguageWorkspaceQuery, body: ZLanguageCreateBody } },
    async (request, reply) =>
      reply.send(
        await createLanguageOperation({
          authentication: request.authentication,
          workspaceId: request.query.workspaceId,
          body: request.body,
          requestId: String(request.id),
          instance: PATH,
        })
      )
  );
};
