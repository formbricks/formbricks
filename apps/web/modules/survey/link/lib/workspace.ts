import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import { Prisma, Workspace } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TOrganizationBilling } from "@formbricks/types/organizations";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import { brandKitLookWithCssSelect, withDefaultKitLook } from "@/modules/brand-kits/lib/kit-look";
import type { TBrandKitLogoPlacement } from "@/modules/brand-kits/types";

/**
 * The workspace as a link survey shows it. `styling` and `logo` are the look of the survey's brand kit
 * (ADR-0067), which `resolveSurveyLook` takes as the kit; the workspace keeps its scripts, and carries its
 * organization's branding.
 */
type TWorkspaceForLinkSurvey = Pick<Workspace, "id" | "name" | "customHeadScripts"> & {
  /** The organization's link survey branding. */
  linkSurveyBranding: boolean;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  logoPlacement: TBrandKitLogoPlacement;
};

export interface TWorkspaceContextForLinkSurvey {
  workspace: TWorkspaceForLinkSurvey;
  /**
   * Stored custom CSS of the survey's brand kit (ENG-3552), source included. Deliberately NOT on
   * `workspace`, which is handed to client components as a whole; only its compiled form reaches the
   * browser.
   */
  customCss: TCustomCssStored | null;
  organizationId: string;
  organizationBilling: TOrganizationBilling;
  /**
   * The kit's favicon and link preview image (ENG-7667), as stored. They show only on a plan that can
   * remove branding, which `resolveSurveyLook` decides.
   */
  brandKitImages: { faviconUrl: string | null; linkPreviewImageUrl: string | null };
}

/**
 * Fetches all workspace-related data needed for link surveys in a single optimized query.
 * Combines workspace, organization, billing and the survey's brand kit using Prisma relationships to
 * minimize database round trips.
 *
 * @param workspaceId - The workspace identifier
 * @param brandKitId - The survey's brand kit (ADR-0067)
 * @returns Object containing the kit's look, organization ID, and billing information
 * @throws ResourceNotFoundError if workspace, organization or kit not found
 * @throws DatabaseError if database query fails
 */
export const getWorkspaceContextForLinkSurvey = reactCache(
  async (workspaceId: string, brandKitId: string): Promise<TWorkspaceContextForLinkSurvey> => {
    validateInputs([workspaceId, ZId], [brandKitId, ZId]);

    try {
      const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: {
          id: true,
          name: true,
          customHeadScripts: true,
          organizationId: true,
          organization: {
            select: {
              id: true,
              linkSurveyBranding: true,
              // Scoped to the workspace's organization: a kit id from elsewhere finds nothing.
              brandKits: {
                where: { id: brandKitId },
                select: { ...brandKitLookWithCssSelect, faviconUrl: true, linkPreviewImageUrl: true },
              },
              billing: {
                select: {
                  stripeCustomerId: true,
                  limits: true,
                  usageCycleAnchor: true,
                  stripe: true,
                },
              },
            },
          },
        },
      });

      if (!workspace) {
        throw new ResourceNotFoundError("Workspace", workspaceId);
      }

      if (!workspace.organization) {
        throw new ResourceNotFoundError("Organization", null);
      }

      if (!workspace.organization.billing) {
        throw new ResourceNotFoundError("OrganizationBilling", workspace.organization.id);
      }

      const [brandKit] = workspace.organization.brandKits;
      if (!brandKit) {
        throw new ResourceNotFoundError("BrandKit", brandKitId);
      }

      return {
        workspace: {
          id: workspace.id,
          name: workspace.name,
          styling: brandKit.styling as TWorkspaceStyling,
          logo: brandKit.logo as TLogo | null,
          logoPlacement: brandKit.logoPlacement,
          linkSurveyBranding: workspace.organization.linkSurveyBranding,
          customHeadScripts: workspace.customHeadScripts,
        },
        customCss: (brandKit.customCss as TCustomCssStored | null) ?? null,
        organizationId: workspace.organizationId,
        organizationBilling: {
          stripeCustomerId: workspace.organization.billing.stripeCustomerId,
          limits: workspace.organization.billing.limits as TOrganizationBilling["limits"],
          usageCycleAnchor: workspace.organization.billing.usageCycleAnchor,
          ...(workspace.organization.billing.stripe === null
            ? {}
            : { stripe: workspace.organization.billing.stripe as TOrganizationBilling["stripe"] }),
        },
        brandKitImages: {
          faviconUrl: brandKit.faviconUrl,
          linkPreviewImageUrl: brandKit.linkPreviewImageUrl,
        },
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);

/** The workspace with its Workspace default kit's look (ADR-0067), for pages shown without a survey. */
export const getWorkspaceById = reactCache(
  async (
    workspaceId: string
  ): Promise<
    | (Pick<Workspace, "name" | "customHeadScripts"> & {
        linkSurveyBranding: boolean;
        styling: TWorkspaceStyling;
        logo: TLogo | null;
      })
    | null
  > => {
    validateInputs([workspaceId, ZId]);

    let workspacePrisma;

    try {
      workspacePrisma = await prisma.workspace.findUnique({
        where: {
          id: workspaceId,
        },
        select: {
          name: true,
          customHeadScripts: true,
          defaultBrandKit: { select: { styling: true, logo: true } },
          organization: { select: { linkSurveyBranding: true } },
        },
      });
      if (!workspacePrisma) return null;

      const { organization, ...workspace } = workspacePrisma;
      return { ...withDefaultKitLook(workspace), linkSurveyBranding: organization.linkSurveyBranding };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error({ err: loggableError(error) }, "Error fetching workspace by id");
        throw new DatabaseError(error.message);
      }
      throw error;
    }
  }
);
