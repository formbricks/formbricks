// PROTOTYPE (ENG-8637), throwaway. The list both Fastify variants serve: `workspace.manage` first, then the
// shared operation. The gate sits here because the operation is shared with the Next route and the other
// ports, which still ask for `workspace.read` only.
import { listLanguagesOperation } from "@/app/api/internal/languages/lib/operations";
import { requireSessionWorkspaceAccess } from "@/app/api/v3/lib/auth";

type TListLanguagesInput = Parameters<typeof listLanguagesOperation>[0];

/**
 * `GET /api/internal/languages?workspaceId=`: the workspace languages, for a caller with `workspace.manage`.
 * The same check the shared operations run before a write. A caller without it, and a workspace that does
 * not exist, get the standard 403 before any language is read.
 */
export const listLanguagesForManager = async (input: TListLanguagesInput): Promise<Response> => {
  const access = await requireSessionWorkspaceAccess(
    input.authentication,
    input.workspaceId,
    "manage",
    input.requestId,
    input.instance
  );
  if (access instanceof Response) return access;

  return listLanguagesOperation(input);
};
