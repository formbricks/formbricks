import "server-only";
import { prisma } from "@formbricks/database";
import { POSTHOG_KEY } from "@/lib/constants";
import { capturePostHogEvent } from "@/lib/posthog";

/**
 * Marks the workspace's app as connected the first time an SDK loads its surveys, from `/environment` or
 * the Targeting list. A one-time flag, so a cached payload's TTL is all the delay it can have. Both
 * routes can see the flag unset at once: only the request whose update flips it sends `app_connected`.
 */
export const markAppSetupCompleted = async ({
  workspaceId,
  organizationId,
  numSurveys,
  actionClasses,
}: {
  workspaceId: string;
  organizationId: string;
  numSurveys: number;
  actionClasses: ReadonlyArray<{ type: string }>;
}): Promise<void> => {
  const { count } = await prisma.workspace.updateMany({
    where: { id: workspaceId, appSetupCompleted: false },
    data: { appSetupCompleted: true },
  });

  if (count === 0 || !POSTHOG_KEY) return;
  capturePostHogEvent(
    workspaceId,
    "app_connected",
    {
      num_surveys: numSurveys,
      num_code_actions: actionClasses.filter((ac) => ac.type === "code").length,
      num_no_code_actions: actionClasses.filter((ac) => ac.type === "noCode").length,
      organization_id: organizationId,
      workspace_id: workspaceId,
    },
    { organizationId, workspaceId }
  );
};
