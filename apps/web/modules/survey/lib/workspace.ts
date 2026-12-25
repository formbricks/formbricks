import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError } from "@formbricks/types/errors";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { loggableError } from "@/lib/utils/loggable-error";
import { withDefaultKitLook, workspaceDefaultKitSelect } from "@/modules/brand-kits/lib/kit-look";
import type { TWorkspaceWithConfig } from "@/modules/custom-css/lib/types";
import {
  type TOrganizationBranding,
  organizationBrandingSelect,
  withOrganizationBranding,
} from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";

// ENG-2949: custom CSS is left out — this workspace reaches client props on the survey list, templates
// and editor pages, and the stored CSS with its previous revision can be ~400 KB. The CSS editor reads
// it through `getWorkspaceCustomCssRecord`. `styling` and `logo` are the Workspace default kit's
// (ADR-0067); the branding is the organization's.
type WorkspaceWithTeam = TWorkspaceWithConfig &
  TOrganizationBranding & {
    styling: TWorkspaceStyling;
    logo: TLogo | null;
    teamIds: string[];
  };

export const getWorkspaceWithTeamIds = reactCache(
  async (workspaceId: string): Promise<WorkspaceWithTeam | null> => {
    let workspacePrisma: Prisma.WorkspaceGetPayload<{
      include: {
        workspaceTeams: { select: { teamId: true } };
        defaultBrandKit: { select: { styling: true; logo: true } };
        organization: { select: { linkSurveyBranding: true; inAppSurveyBranding: true } };
      };
    }> | null = null;

    try {
      workspacePrisma = await prisma.workspace.findUnique({
        where: {
          id: workspaceId,
        },
        include: {
          workspaceTeams: {
            select: {
              teamId: true,
            },
          },
          defaultBrandKit: workspaceDefaultKitSelect.defaultBrandKit,
          ...organizationBrandingSelect,
        },
      });

      if (!workspacePrisma) {
        return null;
      }

      const { workspaceTeams, ...workspace } = workspacePrisma;
      const teamIds = workspaceTeams.map((workspaceTeam) => workspaceTeam.teamId);
      const withLook = withOrganizationBranding(withDefaultKitLook(workspace));

      return {
        ...withLook,
        // Theme values are not validated on write (ENG-3723), and the editor copies the workspace theme
        // into the survey it saves and previews, so a stored value that could add CSS (ENG-2950) is
        // dropped here.
        styling: sanitizeThemeStyling(withLook.styling),
        teamIds,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error({ err: loggableError(error) }, "Error fetching workspace by id");
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);
