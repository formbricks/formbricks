import "server-only";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import type { WorkflowBrandKitStore } from "@formbricks/workflows/server";
import { lockBrandKitsForUse } from "@/modules/brand-kits/lib/kit-use";

/**
 * The brand kit reads a workflow save makes inside its transaction (ADR 0097): the Workspace default kit a
 * Send email step without a kit gets, and the share locks a survey write takes on its kit (ADR-0068), so a
 * save serializes with a kit delete or a narrowing of its availability. The caller's write access to the
 * workspace is checked by the workflow operation before; a kit is usable when it is available there.
 */
export const workflowBrandKitStore: WorkflowBrandKitStore = {
  getWorkspaceDefaultBrandKitId: async (tx, workspaceId) => {
    const [workspace] = await tx.$queryRaw<{ defaultBrandKitId: string }[]>`
      SELECT "defaultBrandKitId" FROM "Workspace" WHERE "id" = ${workspaceId}
    `;
    if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);
    return workspace.defaultBrandKitId;
  },
  lockBrandKitsForUse: async (tx, use) => {
    const verdicts = await lockBrandKitsForUse(tx, use);
    return new Set(
      [...verdicts].flatMap(([brandKitId, verdict]) => (verdict === "usable" ? [brandKitId] : []))
    );
  },
};
