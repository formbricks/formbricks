import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { TOrganizationBilling } from "@formbricks/types/organizations";
import { loggableError } from "@/lib/utils/loggable-error";
import type { TResolvedClientWorkspace } from "@/lib/utils/resolve-client-id";

export const getOrganizationBillingByWorkspaceId = reactCache(
  async (workspace: string | TResolvedClientWorkspace): Promise<TOrganizationBilling | null> => {
    try {
      const organization = await prisma.organization.findFirst({
        where:
          typeof workspace === "string"
            ? { workspaces: { some: { id: workspace } } }
            : { id: workspace.organizationId },
        select: {
          billing: {
            select: {
              stripeCustomerId: true,
              limits: true,
              usageCycleAnchor: true,
              stripe: true,
            },
          },
        },
      });

      if (!organization?.billing) {
        return null;
      }

      return {
        stripeCustomerId: organization.billing.stripeCustomerId,
        limits: organization.billing.limits as TOrganizationBilling["limits"],
        usageCycleAnchor: organization.billing.usageCycleAnchor,
        ...(organization.billing.stripe === null
          ? {}
          : { stripe: organization.billing.stripe as TOrganizationBilling["stripe"] }),
      };
    } catch (error) {
      logger.error(loggableError(error), "Failed to get organization billing by workspace ID");
      return null;
    }
  }
);
