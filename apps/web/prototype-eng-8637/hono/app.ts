// PROTOTYPE (ENG-8637), throwaway. Hono port of `/api/internal/languages`.
// `withV3ApiWrapper`, the Zod schemas and the operations are the app's own, unchanged.
import { Hono } from "hono";
import { createLanguageOperation, listLanguagesOperation } from "@/app/api/internal/languages/lib/operations";
import { ZLanguageCreateBody, ZLanguageWorkspaceQuery } from "@/app/api/internal/languages/schemas";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { asWebHandler } from "../shared/web-handler";

/** `GET /api/internal/languages?workspaceId=`: the workspace languages. Same definition as the Next route. */
export const listLanguages = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZLanguageWorkspaceQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) =>
    listLanguagesOperation({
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

export const app = new Hono();

app.get("/api/internal/languages", (c) => asWebHandler(listLanguages)(c.req.raw));
app.post("/api/internal/languages", (c) => asWebHandler(createLanguage)(c.req.raw));
