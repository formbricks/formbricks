import "server-only";
import type { TCreativePayload } from "@formbricks/creatives";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  TJsWorkspaceStateActionClass,
  TJsWorkspaceStateSurvey,
  TJsWorkspaceStateWorkspaceSetting,
} from "@formbricks/types/js";
import { SDK_SURVEY_LIMIT } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import {
  MAX_DELIVERED_CREATIVES,
  type TDeliveredCreativeRow,
  deliveredCreativeSelect,
  getCreativesShowingNowWhere,
  getPopupSurveyIds,
  getUpcomingCreativesWhere,
  toCreativePayloads,
} from "@/modules/ee/creatives/lib/delivery";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import { resolveStorageUrlsInObject } from "@/modules/storage/utils";
import {
  type TRespondentCustomCss,
  resolveRespondentCustomCss,
} from "@/modules/survey/link/lib/respondent-custom-css";
import {
  type TStoredKitLook,
  buildAppSurvey,
  getInteractionRefresh,
  liveAppSurveyWhere,
  toRespondentCssInputs,
} from "./app-survey-data";
import { appSurveySelect } from "./app-survey-select";

/**
 * Optimized data fetcher for environment state
 * Uses a single Prisma query with strategic includes to minimize database calls
 * Critical for performance on high-frequency endpoint serving hundreds of thousands of SDK clients
 */
export interface WorkspaceStateData {
  workspace: {
    id: string;
    organizationId: string;
    appSetupCompleted: boolean;
    workspaceSettings: TJsWorkspaceStateWorkspaceSetting;
  };
  surveys: TJsWorkspaceStateSurvey[];
  actionClasses: TJsWorkspaceStateActionClass[];
  creatives: TCreativePayload[];
}

/** The workspace fields `buildWorkspaceSettings` reads. */
export const workspaceSettingsSelect = {
  id: true,
  recontactDays: true,
  clickOutsideClose: true,
  overlay: true,
  placement: true,
  // Branding is the organization's (Organization settings › General); the SDK reads it as before.
  organization: { select: { inAppSurveyBranding: true } },
  // The Workspace default kit (ADR-0067): its theme and CSS are the workspace-level ones the SDK
  // receives. Its stored custom CSS (ENG-3552) is read only to derive the compiled output; the stored
  // value carries the editable source and never reaches the response.
  defaultBrandKit: { select: { styling: true, customCss: true } },
} as const;

/** The `workspace` the SDK payloads carry, with the compiled workspace CSS when there is any. */
export const buildWorkspaceSettings = (
  workspace: Omit<
    Prisma.WorkspaceGetPayload<{ select: typeof workspaceSettingsSelect }>,
    "defaultBrandKit"
  > & { defaultBrandKit: TStoredKitLook },
  customCss: TRespondentCustomCss["workspace"]
): TJsWorkspaceStateWorkspaceSetting => ({
  id: workspace.id,
  recontactDays: workspace.recontactDays,
  clickOutsideClose: workspace.clickOutsideClose,
  overlay: workspace.overlay,
  placement: workspace.placement,
  inAppSurveyBranding: workspace.organization.inAppSurveyBranding,
  styling: resolveStorageUrlsInObject(workspace.defaultBrandKit.styling),
  ...(customCss ? { customCss } : {}),
});

/**
 * The creatives the payload carries: those that can show now, then the soonest upcoming ones in the
 * capacity left, so creatives scheduled for later never push out one that is showing. An upcoming one
 * past the cap arrives once it has started, with the next payload the SDK reads (every 30 minutes).
 * Newest first, like `showingNow`.
 */
export const withUpcomingCreatives = async (
  workspaceId: string,
  showingNow: TDeliveredCreativeRow[],
  now: Date
): Promise<TDeliveredCreativeRow[]> => {
  const capacity = MAX_DELIVERED_CREATIVES - showingNow.length;
  if (capacity <= 0) return showingNow;
  const upcoming = await prisma.creative.findMany({
    where: { workspaceId, ...getUpcomingCreativesWhere(now) },
    orderBy: [{ startAt: "asc" }, { createdAt: "desc" }],
    take: capacity,
    select: deliveredCreativeSelect,
  });
  if (upcoming.length === 0) return showingNow;
  return [...showingNow, ...upcoming].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
};

/**
 * Single optimized query that fetches all required data
 * Replaces multiple separate service calls with one efficient database operation
 */
export const getWorkspaceStateData = async (workspaceId: string): Promise<WorkspaceStateData> => {
  validateInputs([workspaceId, ZId]);

  try {
    const now = new Date();
    // Single query that fetches everything needed for environment state
    // Uses strategic includes and selects to minimize data transfer
    const workspaceData = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        ...workspaceSettingsSelect,
        organizationId: true,
        legacyEnvironmentId: true,
        appSetupCompleted: true,
        overlayColor: true,
        overlayOpacity: true,
        defaultBrandKitId: true,
        // Action classes (optimized for environment state)
        actionClasses: {
          select: {
            id: true,
            type: true,
            name: true,
            key: true,
            noCodeConfig: true,
          },
        },
        // Surveys (optimized for app surveys only)
        surveys: {
          where: liveAppSurveyWhere,
          orderBy: {
            createdAt: "desc",
          },
          take: SDK_SURVEY_LIMIT, // Bounds the payload; 30 unless the instance raises it (ENG-7865)
          select: appSurveySelect,
        },
        // ENG-3994: the creatives the SDK shows, newest first; those that can show now come first.
        creatives: {
          where: getCreativesShowingNowWhere(now),
          orderBy: { createdAt: "desc" },
          take: MAX_DELIVERED_CREATIVES,
          select: deliveredCreativeSelect,
        },
      },
    });

    if (!workspaceData) {
      throw new ResourceNotFoundError("workspace", workspaceId);
    }
    const defaultBrandKit: TStoredKitLook = workspaceData.defaultBrandKit;

    // Creatives reach sites only while the licence includes them (ENG-6602); nothing is written either
    // way, so ones that were Active show again by themselves once it does. The licence read is cached,
    // and this payload's own 60 s cache adds at most a minute to the licence's refresh. Each creative's
    // look starts from its Destination survey's kit, else the Workspace default kit, never from the
    // survey's own styling (ENG-3998, ENG-7665).
    const creatives = (await getIsCreativesEnabled(workspaceData.organizationId))
      ? await toCreativePayloads(
          await withUpcomingCreatives(workspaceData.id, workspaceData.creatives, now),
          {
            publicDomain: getPublicDomain(),
            defaultKitStyling: defaultBrandKit.styling,
          }
        )
      : [];

    // A creative opens its survey as a popup from this payload alone, so every such survey has to be in
    // it — also one outside the newest sent, and one with no trigger of its own (it is sent with
    // `triggers: []`, which every SDK reads as "never show it by itself").
    const newestSurveyIds = new Set(workspaceData.surveys.map(({ id }) => id));
    const missingSurveyIds = getPopupSurveyIds(creatives).filter((id) => !newestSurveyIds.has(id));
    const appSurveys =
      missingSurveyIds.length > 0
        ? [
            ...workspaceData.surveys,
            ...(await prisma.survey.findMany({
              where: { id: { in: missingSurveyIds }, workspaceId, ...liveAppSurveyWhere },
              select: appSurveySelect,
            })),
          ]
        : workspaceData.surveys;

    const interactionRefresh = await getInteractionRefresh(workspaceId, appSurveys);

    // Compiled custom CSS (ENG-3552): the Workspace default kit's once, in `workspaceSettings`; each
    // survey's own in the survey, only while its style overrides apply (ENG-3723); and, for a survey on
    // another brand kit, that kit's in the survey (`brandKitCustomCss`, ADR-0067).
    const customCss = await resolveRespondentCustomCss({
      workspaceCustomCss: defaultBrandKit.customCss,
      allowStyleOverwrite: defaultBrandKit.styling?.allowStyleOverwrite,
      ...toRespondentCssInputs(appSurveys, workspaceData.defaultBrandKitId),
    });

    const transformedSurveys = appSurveys.map((survey) =>
      buildAppSurvey(survey, { workspace: workspaceData, customCss, interactionRefresh })
    );

    return {
      workspace: {
        id: workspaceData.id,
        organizationId: workspaceData.organizationId,
        appSetupCompleted: workspaceData.appSetupCompleted,
        workspaceSettings: buildWorkspaceSettings(workspaceData, customCss.workspace),
      },
      // The runtime shape carries extra back-compat fields (placeholder
      // segment, `hasFilters`, mirrored `environmentId`) that aren't part of
      // the modern `TJsWorkspaceStateSurvey`. Cast through unknown — this is
      // intentional and only this endpoint's response widens the type.
      surveys: resolveStorageUrlsInObject(transformedSurveys) as unknown as TJsWorkspaceStateSurvey[],
      actionClasses: workspaceData.actionClasses,
      creatives,
    };
  } catch (error) {
    if (error instanceof ResourceNotFoundError) {
      throw error;
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      logger.error(loggableError(error), "Database error in getWorkspaceStateData");
      throw new DatabaseError(`Database error when fetching environment state for ${workspaceId}`);
    }

    logger.error(loggableError(error), "Unexpected error in getWorkspaceStateData");
    throw error;
  }
};
