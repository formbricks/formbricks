import "server-only";
import { requireWorkspaceActionAccess } from "@/app/api/internal/lib/workspace-access";
import { successResponse } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { listUsableBrandKitLooks } from "@/modules/brand-kits/lib/service";

/**
 * `GET /api/internal/workspaces/{workspaceId}/brand-kits`: the brand kits the caller may use in the
 * workspace (ADR-0066), by name, each with the look its picker card and the previews show, and which one is
 * the Workspace default kit. The survey editor's Styling tab and the Appearance page read it (ENG-7663).
 * A reader of the workspace gets an empty list: only `workspace.write` may pick a kit. The kits' CSS stays
 * on the server.
 */
export async function listWorkspaceBrandKitsOperation({
  authentication,
  workspaceId,
  requestId,
  instance,
}: {
  authentication: TV3Authentication;
  workspaceId: string;
  requestId: string;
  instance?: string;
}): Promise<Response> {
  const access = await requireWorkspaceActionAccess({
    authentication,
    workspaceId,
    action: "workspace.read",
    requestId,
    instance,
  });
  if (access instanceof Response) return access;

  // Throws `ResourceNotFoundError` for a workspace deleted since the check: the wrapper's uniform 403.
  const brandKits = await listUsableBrandKitLooks({
    actor: { type: "user", id: access.userId },
    workspaceId,
  });
  return successResponse(brandKits, { requestId });
}
