import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZString } from "@formbricks/types/common";
import { DatabaseError, UnknownError } from "@formbricks/types/errors";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { TOrganizationWorkspace } from "@/modules/ee/teams/team-list/types/workspace";

export const getWorkspacesByOrganizationId = reactCache(
  async (organizationId: string): Promise<TOrganizationWorkspace[]> => {
    validateInputs([organizationId, ZString]);

    try {
      const workspaces = await prisma.workspace.findMany({
        where: {
          organizationId,
        },
        select: {
          id: true,
          name: true,
        },
      });

      return workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
      }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error(loggableError(error), "Error fetching workspaces by organization id");
        throw new DatabaseError(error.message);
      }

      throw new UnknownError("Error while fetching workspaces");
    }
  }
);
