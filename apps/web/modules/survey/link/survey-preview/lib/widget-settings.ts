import "server-only";
import { prisma } from "@formbricks/database";
import type { WorkspaceSelect } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";

const widgetSettingsSelect = {
  placement: true,
  clickOutsideClose: true,
  overlay: true,
  overlayColor: true,
  overlayOpacity: true,
  organization: { select: { inAppSurveyBranding: true } },
} satisfies WorkspaceSelect;

/** Where and how the workspace's web/app surveys show, unless a survey says otherwise. */
export const getWorkspaceWidgetSettings = async (workspaceId: string) => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: widgetSettingsSelect,
  });
  if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);

  const { organization, ...settings } = workspace;
  return { ...settings, inAppSurveyBranding: organization.inAppSurveyBranding };
};

export type TWorkspaceWidgetSettings = Awaited<ReturnType<typeof getWorkspaceWidgetSettings>>;
