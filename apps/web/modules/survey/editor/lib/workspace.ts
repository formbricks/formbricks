import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Language, Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { loggableError } from "@/lib/utils/loggable-error";
import { withDefaultKitLook, workspaceDefaultKitSelect } from "@/modules/brand-kits/lib/kit-look";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import {
  organizationBrandingSelect,
  withOrganizationBranding,
} from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";

/**
 * ENG-2949: custom CSS (source, compiled output and the previous revision — up to ~400 KB) is left out.
 * This feeds the editor's client state on every tab-focus refetch; the CSS editor reads it through
 * `getWorkspaceCustomCssRecord` instead.
 */
// Knowledge Graph context belongs to Topics & Subtopics, not survey authoring or its refresh payload.
export type TEditorWorkspace = TWorkspaceWithoutCustomCss;

export const getWorkspace = reactCache(async (workspaceId: string): Promise<TEditorWorkspace | null> => {
  try {
    const workspacePrisma = await prisma.workspace.findUnique({
      where: {
        id: workspaceId,
      },
      omit: { knowledgeGraphId: true },
      include: {
        defaultBrandKit: workspaceDefaultKitSelect.defaultBrandKit,
        ...organizationBrandingSelect,
      },
    });

    // The Workspace default kit's look (ADR-0067). The editor shows every survey with it until a survey
    // can pick another kit (ENG-7663). The badge follows the organization's branding.
    return workspacePrisma ? withOrganizationBranding(withDefaultKitLook(workspacePrisma)) : null;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      logger.error({ err: loggableError(error) }, "Error fetching workspace");
      throw new DatabaseError(error.message);
    }
    throw error;
  }
});

export const getWorkspaceLanguages = reactCache(async (workspaceId: string): Promise<Language[]> => {
  const workspace = await prisma.workspace.findUnique({
    where: {
      id: workspaceId,
    },
    select: {
      languages: {
        orderBy: {
          code: "asc",
        },
      },
    },
  });
  if (!workspace) {
    throw new ResourceNotFoundError("Workspace not found", workspaceId);
  }
  return workspace.languages;
});
