import "server-only";
import { cache as reactCache } from "react";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import type { TCustomCssCompiled } from "@formbricks/types/custom-css";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { sanitizeThemeStyling } from "@formbricks/types/styling-values";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TAuthorizationActor } from "@/lib/authorization";
import { cache } from "@/lib/cache";
import { loggableError } from "@/lib/utils/loggable-error";
import { toDeliveredCustomCss } from "@/modules/custom-css/lib/delivery";
import { parseStoredCustomCss } from "@/modules/custom-css/lib/service";
import { isSurveyEmailStyled, toBrandKitEmail } from "../email-style";
import { listUsableBrandKits } from "./authorization";
import { DefaultBrandKitOwnerChangedError } from "./kit-errors";
import { type TBrandKitLook, type TBrandKitOption, brandKitLookSelect } from "./kit-look";
import { lockBrandKitForUse } from "./kit-use";
import { getEmailLogoUrl, getEmailPickerLook } from "./resolve-email-style";

/** The look of a survey's brand kit (ADR-0067). Throws `ResourceNotFoundError` for an unknown survey. */
export const getSurveyBrandKitLook = reactCache(async (surveyId: string): Promise<TBrandKitLook> => {
  const survey = await prisma.survey.findUnique({
    where: { id: surveyId },
    select: { brandKit: { select: brandKitLookSelect } },
  });
  if (!survey) {
    throw new ResourceNotFoundError("Survey", surveyId);
  }
  return survey.brandKit;
});

/**
 * The brand kit a survey uses, as the survey editor's Styling tab starts with it (ENG-7663): its name, its
 * look (theme values that could add CSS dropped, ENG-2950), whether it is its workspace's Workspace default
 * kit, and its stored CSS, which the editor's Custom CSS card inherits. Server only: the CSS carries the
 * editable source. Throws `ResourceNotFoundError` for an unknown survey.
 */
export const getSurveyBrandKit = reactCache(
  async (surveyId: string): Promise<TBrandKitOption & { customCss: unknown }> => {
    const survey = await prisma.survey.findUnique({
      where: { id: surveyId },
      select: {
        workspace: { select: { defaultBrandKitId: true } },
        brandKit: { select: { ...brandKitLookSelect, name: true, customCss: true, email: true } },
      },
    });
    if (!survey) throw new ResourceNotFoundError("Survey", surveyId);
    const { brandKit } = survey;
    return {
      id: brandKit.id,
      name: brandKit.name,
      styling: sanitizeThemeStyling(brandKit.styling as TWorkspaceStyling),
      logo: brandKit.logo as TLogo | null,
      logoPlacement: brandKit.logoPlacement,
      isWorkspaceDefault: brandKit.id === survey.workspace.defaultBrandKitId,
      styleSurveyEmails: isSurveyEmailStyled(toBrandKitEmail(brandKit.email)),
      customCss: brandKit.customCss,
    };
  }
);

/**
 * The kits `actor` may use in the workspace (`listUsableBrandKits`), each with its look, for the pickers of
 * the survey editor and the Appearance page (ENG-7663). In name order; the Workspace default kit flagged.
 * Theme values are not validated on write (ENG-3723) and the look reaches previews, so a stored value that
 * could add CSS (ENG-2950) is dropped. Throws `ResourceNotFoundError` for an unknown workspace.
 */
export const listUsableBrandKitLooks = async ({
  actor,
  workspaceId,
}: Readonly<{ actor: TAuthorizationActor; workspaceId: string }>): Promise<TBrandKitOption[]> => {
  const usable = await listUsableBrandKits({ actor, workspaceId });
  if (usable.length === 0) return [];

  const [workspace, looks] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { defaultBrandKitId: true } }),
    prisma.brandKit.findMany({
      where: { id: { in: usable.map((kit) => kit.id) } },
      // The email style too, for the email logo and colors a Send email step's picker and body editor show
      // (ENG-7915, ENG-7920), and whether the survey editor's Styling tab says its emails use the style.
      select: { ...brandKitLookSelect, email: true },
    }),
  ]);
  if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);

  const lookById = new Map(looks.map((look) => [look.id, look]));
  return usable.flatMap(({ id, name }) => {
    const look = lookById.get(id);
    // A kit deleted between the two reads is left out.
    if (!look) return [];
    const styling = sanitizeThemeStyling(look.styling as TWorkspaceStyling);
    const logo = look.logo as TLogo | null;
    const email = toBrandKitEmail(look.email);
    const emailKit = { styling, logo, email };
    return [
      {
        id,
        name,
        styling,
        logo,
        logoPlacement: look.logoPlacement,
        emailLogoUrl: getEmailLogoUrl(emailKit),
        emailLook: getEmailPickerLook(emailKit),
        styleSurveyEmails: isSurveyEmailStyled(email),
        isWorkspaceDefault: id === workspace.defaultBrandKitId,
      },
    ];
  });
};

/**
 * The compiled CSS a kit delivers to respondents (what the link page and the SDK get), for the survey
 * editor's preview of a kit picked but not saved yet. `undefined` for a kit without CSS or an unknown kit.
 * The caller checks the kit is usable first.
 */
export const getBrandKitDeliveredCss = async (
  brandKitId: string
): Promise<TCustomCssCompiled | undefined> => {
  const kit = await prisma.brandKit.findUnique({ where: { id: brandKitId }, select: { customCss: true } });
  return kit ? toDeliveredCustomCss(parseStoredCustomCss(kit.customCss), "workspace") : undefined;
};

/**
 * Make `brandKitId` the workspace's Workspace default kit (ENG-7663): its new surveys start with it; its
 * existing surveys keep their kit (ADR-0067). The caller checks `assertCanSetWorkspaceDefaultBrandKit`
 * first. Returns the workspace's organization and the kit it replaced. Throws `ResourceNotFoundError` for
 * an unknown workspace. With `expectedUpdatedAt` (the workspace's `updatedAt` from the caller's read), a
 * workspace changed since throws `DefaultBrandKitOwnerChangedError` and nothing is written; the update is a
 * compare-and-set on `updatedAt`, so a write landing between the read and it also counts.
 *
 * The SDK environment state carries the default kit's theme and CSS in `workspaceSettings`, so its cache
 * is dropped. Best-effort: a failed invalidation only delays the change by the cache TTL.
 */
export const setWorkspaceDefaultBrandKit = async (
  workspaceId: string,
  brandKitId: string,
  expectedUpdatedAt?: Date
): Promise<{ organizationId: string; previousBrandKitId: string }> => {
  const workspace = await prisma.$transaction(async (tx) => {
    // The row locked before the read, so two concurrent changes can't both report the same replaced kit
    // (the audit's previous value); the same lock `setOrganizationDefaultBrandKit` takes on its row.
    const [current] = await tx.$queryRaw<
      { organizationId: string; defaultBrandKitId: string; updatedAt: Date }[]
    >`
      SELECT "organizationId", "defaultBrandKitId", "updated_at" AS "updatedAt"
      FROM "Workspace" WHERE "id" = ${workspaceId} FOR NO KEY UPDATE
    `;
    if (!current) throw new ResourceNotFoundError("Workspace", workspaceId);
    if (expectedUpdatedAt && current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw new DefaultBrandKitOwnerChangedError("workspace", expectedUpdatedAt, current.updatedAt);
    }
    // The kit must still be available here when the write lands, not only when it was authorized.
    await lockBrandKitForUse(tx, { brandKitId, workspaceId });
    // Compare-and-set: with a precondition, the row matches only if nobody wrote it since the read.
    const { count } = await tx.workspace.updateMany({
      where: { id: workspaceId, ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}) },
      data: { defaultBrandKitId: brandKitId },
    });
    if (count === 0) {
      const now = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { updatedAt: true } });
      if (!now || !expectedUpdatedAt) throw new ResourceNotFoundError("Workspace", workspaceId);
      throw new DefaultBrandKitOwnerChangedError("workspace", expectedUpdatedAt, now.updatedAt);
    }
    return current;
  });

  try {
    const result = await cache.del([createCacheKey.workspace.state(workspaceId)]);
    if (!result.ok)
      logger.warn({ workspaceId }, "Could not invalidate the workspace state after a kit change");
  } catch (error) {
    logger.warn(
      { err: loggableError(error), workspaceId },
      "Could not invalidate the workspace state after a kit change"
    );
  }

  return { organizationId: workspace.organizationId, previousBrandKitId: workspace.defaultBrandKitId };
};

/**
 * The workspace's Workspace default kit, as the Appearance page's Brand kit card starts with it (ENG-7663):
 * its name and look (theme values that could add CSS dropped, ENG-2950). Throws `ResourceNotFoundError` for
 * an unknown workspace.
 */
export const getWorkspaceDefaultBrandKit = reactCache(
  async (workspaceId: string): Promise<TBrandKitOption> => {
    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { defaultBrandKit: { select: { ...brandKitLookSelect, name: true } } },
    });
    if (!workspace) throw new ResourceNotFoundError("Workspace", workspaceId);
    const { defaultBrandKit } = workspace;
    return {
      id: defaultBrandKit.id,
      name: defaultBrandKit.name,
      styling: sanitizeThemeStyling(defaultBrandKit.styling as TWorkspaceStyling),
      logo: defaultBrandKit.logo as TLogo | null,
      logoPlacement: defaultBrandKit.logoPlacement,
      isWorkspaceDefault: true,
    };
  }
);
