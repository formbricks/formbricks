// PROTOTYPE (ENG-8637), throwaway. Fastify port of `/api/internal/languages`, two variants side by side:
//   /api/internal/languages          adapter: `withV3ApiWrapper` unchanged, behind the Web bridge
//   /api/internal/languages-native   native: Fastify hooks + Zod validator compiler, see ./native.ts
import Fastify, { type FastifyInstance } from "fastify";
import { createLanguageOperation } from "@/app/api/internal/languages/lib/operations";
import { ZLanguageCreateBody, ZLanguageWorkspaceQuery } from "@/app/api/internal/languages/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { asWebHandler } from "../shared/web-handler";
import { listLanguagesForManager } from "./list-languages";
import { nativeLanguagesRoutes } from "./native";
import { bridge, passBodiesThrough } from "./web-bridge";

/** `GET /api/internal/languages?workspaceId=`: the workspace languages, for a caller with `workspace.manage`. */
export const listLanguages = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZLanguageWorkspaceQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listLanguagesForManager({
      authentication,
      workspaceId: parsedInput.query.workspaceId,
      requestId,
      instance,
    }),
});

/** `POST /api/internal/languages?workspaceId=`: add a language to the workspace. */
export const createLanguage = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZLanguageWorkspaceQuery, body: ZLanguageCreateBody },
  action: "created",
  targetType: "language",
  handler: async ({ authentication, parsedInput, requestId, instance, auditLog }) =>
    createLanguageOperation({
      authentication,
      workspaceId: parsedInput.query.workspaceId,
      body: parsedInput.body,
      requestId,
      instance,
      auditLog,
    }),
});

export const buildApp = (): FastifyInstance => {
  const app = Fastify({ logger: false });

  void app.register(async (scope) => {
    passBodiesThrough(scope);
    scope.get("/api/internal/languages", bridge(asWebHandler(listLanguages)));
    scope.post("/api/internal/languages", bridge(asWebHandler(createLanguage)));
  });

  void app.register(nativeLanguagesRoutes);

  return app;
};
