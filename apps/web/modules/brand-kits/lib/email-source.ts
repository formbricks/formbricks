import "server-only";
import { cache as reactCache } from "react";
import { prisma } from "@formbricks/database";
import type { BrandKitGetPayload } from "@formbricks/database/prisma";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { type TBrandKitEmail, toBrandKitEmail } from "../email-style";
import type { TEmailStyleKit } from "./resolve-email-style";

/**
 * What server code building an email reads of a brand kit (ADR 0098): its survey look, which an email
 * style field left unset follows (theme values that could add CSS dropped, ENG-2950), and the email style
 * with every field named. What `resolveEmailStyle` takes as its kit.
 */
export type TBrandKitEmailSource = TEmailStyleKit & {
  id: string;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  email: TBrandKitEmail;
};

/** Prisma select for a kit's email source. */
export const brandKitEmailSourceSelect = { id: true, styling: true, logo: true, email: true } as const;

type TEmailSourceRow = BrandKitGetPayload<{ select: typeof brandKitEmailSourceSelect }>;

export const toBrandKitEmailSource = (row: TEmailSourceRow): TBrandKitEmailSource => ({
  id: row.id,
  styling: sanitizeThemeStyling(row.styling),
  logo: row.logo ?? null,
  email: toBrandKitEmail(row.email),
});

/** A kit's email source by id (a Send email step's kit); `null` for an unknown kit. */
export const getBrandKitEmailSource = async (brandKitId: string): Promise<TBrandKitEmailSource | null> => {
  const row = await prisma.brandKit.findUnique({
    where: { id: brandKitId },
    select: brandKitEmailSourceSelect,
  });
  return row ? toBrandKitEmailSource(row) : null;
};

/**
 * The email sources of the kits a workflow run's Send email steps name, by id (ADR 0096): only the kits of
 * the workspace's organization that are available in the workspace. A kit that is gone, of another
 * organization or no longer available there is left out, and its steps send in the Workspace default kit.
 */
export const getUsableBrandKitEmailSources = async (
  workspaceId: string,
  brandKitIds: ReadonlyArray<string>
): Promise<Map<string, TBrandKitEmailSource>> => {
  if (brandKitIds.length === 0) return new Map();
  const rows = await prisma.brandKit.findMany({
    where: {
      id: { in: [...new Set(brandKitIds)] },
      organization: { workspaces: { some: { id: workspaceId } } },
      OR: [{ availability: "all" }, { workspaces: { some: { workspaceId } } }],
    },
    select: brandKitEmailSourceSelect,
  });
  return new Map(rows.map((row) => [row.id, toBrandKitEmailSource(row)]));
};

/**
 * The email source of a survey's kit (follow-ups, the verification email). Throws `ResourceNotFoundError`
 * for an unknown survey.
 */
export const getSurveyBrandKitEmailSource = reactCache(
  async (surveyId: string): Promise<TBrandKitEmailSource> => {
    const survey = await prisma.survey.findUnique({
      where: { id: surveyId },
      select: { brandKit: { select: brandKitEmailSourceSelect } },
    });
    if (!survey) throw new ResourceNotFoundError("Survey", surveyId);
    return toBrandKitEmailSource(survey.brandKit);
  }
);

/**
 * The email source of a workspace's Workspace default kit (a Send email step whose kit is gone). Throws
 * `ResourceNotFoundError` for an unknown workspace.
 */
export const getWorkspaceDefaultBrandKitEmailSource = async (
  workspaceId: string
): Promise<TBrandKitEmailSource> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { defaultBrandKit: { select: brandKitEmailSourceSelect } },
  });
  if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);
  return toBrandKitEmailSource(workspace.defaultBrandKit);
};

/**
 * The email source of an organization's Organization default kit (the logo of team emails); `null` for an
 * unknown organization or one without a default kit.
 */
export const getOrganizationDefaultBrandKitEmailSource = async (
  organizationId: string
): Promise<TBrandKitEmailSource | null> => {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { defaultBrandKit: { select: brandKitEmailSourceSelect } },
  });
  return organization?.defaultBrandKit ? toBrandKitEmailSource(organization.defaultBrandKit) : null;
};
