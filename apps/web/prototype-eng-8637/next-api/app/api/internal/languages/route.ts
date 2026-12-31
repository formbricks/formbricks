// PROTOTYPE (ENG-8637), throwaway. Second Next.js app port of `/api/internal/languages`: the route file as it is
// today, except that this port's list asks `workspace.manage`.
import { createLanguageOperation, listLanguagesOperation } from "@/app/api/internal/languages/lib/operations";
import { ZLanguageCreateBody, ZLanguageWorkspaceQuery } from "@/app/api/internal/languages/schemas";
import { requireActionAccess } from "@/app/api/internal/lib/action-access";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";

/**
 * `GET /api/internal/languages?workspaceId=`: the workspace languages, for a caller with `workspace.manage`.
 * The shared operation asks only `workspace.read`, so the stricter check runs here first: without it the
 * caller gets the uniform 403 (401 without a session) and the operation, which reads the languages, never runs.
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

export { listLanguages as GET, createLanguage as POST };
