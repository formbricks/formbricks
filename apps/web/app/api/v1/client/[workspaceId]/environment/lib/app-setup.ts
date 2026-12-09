import "server-only";
import { prisma } from "@formbricks/database";
import { POSTHOG_KEY } from "@/lib/constants";
import { capturePostHogEvent } from "@/lib/posthog";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";

/**
 * Marks the workspace's app as connected the first time an SDK loads its surveys, from `/environment` or
 * the Targeting list. A one-time flag, so a cached payload's TTL is all the delay it can have.
 */
export const markAppSetupCompleted = async ({
  workspaceId,
  numSurveys,
  actionClasses,
}: {
  workspaceId: string;
  numSurveys: number;
  actionClasses: ReadonlyArray<{ type: string }>;
}): Promise<void> => {
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { appSetupCompleted: true },
  });

  if (!POSTHOG_KEY) return;
  const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
  capturePostHogEvent(
    workspaceId,
    "app_connected",
    {
      num_surveys: numSurveys,
      num_code_actions: actionClasses.filter((ac) => ac.type === "code").length,
      num_no_code_actions: actionClasses.filter((ac) => ac.type === "noCode").length,
      organization_id: organizationId ?? "",
      workspace_id: workspaceId,
    },
    organizationId ? { organizationId, workspaceId } : undefined
  );
};
