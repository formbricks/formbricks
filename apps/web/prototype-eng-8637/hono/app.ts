// PROTOTYPE (ENG-8637), throwaway. Hono port of `/api/internal/languages`.
// `withV3ApiWrapper`, the Zod schemas and the operations are the app's own, unchanged.
import { Hono } from "hono";
import { createLanguageOperation, listLanguagesOperation } from "@/app/api/internal/languages/lib/operations";
import { ZLanguageCreateBody, ZLanguageWorkspaceQuery } from "@/app/api/internal/languages/schemas";
import { requireActionAccess } from "@/app/api/internal/lib/action-access";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { asWebHandler } from "../shared/web-handler";

/**
 * `GET /api/internal/languages?workspaceId=`: the workspace languages. Unlike the Next route, listing asks
 * for `workspace.manage`: the check runs here, before the shared operation, so a caller with only
 * `workspace.read` gets the uniform 403 and no language is read. The operation then repeats its own
 * `workspace.read` check, which a manager passes.
 */
export const listLanguages = withV3ApiWrapper({
  auth: "session",
  schemas: { query: ZLanguageWorkspaceQuery },
  handler: async ({ authentication, parsedInput, requestId, instance }) => {
    const { workspaceId } = parsedInput.query;
    const access = await requireActionAccess({
      authentication,
      action: "workspace.manage",
      resource: { type: "workspace", id: workspaceId },
      requestId,
      instance,
    });
    if (access instanceof Response) return access;

    return listLanguagesOperation({ authentication, workspaceId, requestId, instance });
  },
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
