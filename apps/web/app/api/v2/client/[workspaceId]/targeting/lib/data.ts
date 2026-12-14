import "server-only";
import type { TCreativePayload } from "@formbricks/creatives";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import type { TJsWorkspaceStateActionClass, TJsWorkspaceStateWorkspaceSetting } from "@formbricks/types/js";
import {
  MAX_TARGETING_SURVEYS,
  getInteractionRefresh,
  liveAppSurveyWhere,
  segmentHasFilters,
} from "@/app/api/v1/client/[workspaceId]/environment/lib/app-survey-data";
import {
  buildWorkspaceSettings,
  withUpcomingCreatives,
  workspaceSettingsSelect,
} from "@/app/api/v1/client/[workspaceId]/environment/lib/data";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import {
  MAX_DELIVERED_CREATIVES,
  deliveredCreativeSelect,
  getCreativesShowingNowWhere,
  getPopupSurveyIds,
  toCreativePayloads,
} from "@/modules/ee/creatives/lib/delivery";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";

/**
 * What SDK Core reads of a survey to decide whether it shows. No content: the survey itself is fetched
 * from the survey endpoint once it passes (ADR 0101). `segment.filters` is read only to work out
 * `hasFilters` and the interaction refresh, never sent.
 */
const targetingSurveySelect = {
  id: true,
  triggers: { select: { actionClass: { select: { name: true } } } },
  displayOption: true,
  displayLimit: true,
  recontactDays: true,
  displayPercentage: true,
  delay: true,
  segment: { select: { id: true, filters: true } },
  languages: {
    select: { default: true, enabled: true, language: { select: { code: true, alias: true } } },
  },
  autoSelectLanguage: true,
  showConditions: true,
  workspaceOverwrites: true,
} satisfies Prisma.SurveySelect;

type TTargetingSurveyRow = Prisma.SurveyGetPayload<{ select: typeof targetingSurveySelect }>;

export type TTargetingSurvey = Omit<TTargetingSurveyRow, "segment" | "displayPercentage"> & {
  displayPercentage: number | null;
  segment: { id: string; hasFilters: boolean } | null;
  interactionRefresh?: { onDisplay: boolean; onResponse: boolean; onFinished: boolean };
};

export interface TTargetingListData {
  workspace: {
    id: string;
    organizationId: string;
    appSetupCompleted: boolean;
    workspaceSettings: TJsWorkspaceStateWorkspaceSetting;
  };
  surveys: TTargetingSurvey[];
  actionClasses: TJsWorkspaceStateActionClass[];
  creatives: TCreativePayload[];
}

/**
 * The Targeting list's data: the workspace settings, action classes and creatives as the environment
 * state has them, and up to 250 live app surveys, newest first, without content. Its own query.
 */
export const getTargetingListData = async (workspaceId: string): Promise<TTargetingListData> => {
  validateInputs([workspaceId, ZId]);

  try {
    const now = new Date();
    const workspaceData = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        ...workspaceSettingsSelect,
        organizationId: true,
        appSetupCompleted: true,
        actionClasses: {
          select: { id: true, type: true, name: true, key: true, noCodeConfig: true },
        },
        surveys: {
          where: liveAppSurveyWhere,
          orderBy: { createdAt: "desc" },
          // One past the cap, only to tell a workspace that has more.
          take: MAX_TARGETING_SURVEYS + 1,
          select: targetingSurveySelect,
        },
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

    if (workspaceData.surveys.length > MAX_TARGETING_SURVEYS) {
      logger.warn(
        { workspaceId, limit: MAX_TARGETING_SURVEYS },
        "Workspace has more live app surveys than the Targeting list holds"
      );
    }
    const newestSurveys = workspaceData.surveys.slice(0, MAX_TARGETING_SURVEYS);

    // Creatives reach sites only while the licence includes them (ENG-6602), as in the environment state.
    const creatives = (await getIsCreativesEnabled(workspaceData.organizationId))
      ? await toCreativePayloads(
          await withUpcomingCreatives(workspaceData.id, workspaceData.creatives, now),
          {
            publicDomain: getPublicDomain(),
            defaultKitStyling: workspaceData.defaultBrandKit.styling,
          }
        )
      : [];

    // A creative opens its survey from this list, so a survey it opens is listed even past the cap.
    const listedIds = new Set(newestSurveys.map(({ id }) => id));
    const missingSurveyIds = getPopupSurveyIds(creatives).filter((id) => !listedIds.has(id));
    const surveys =
      missingSurveyIds.length > 0
        ? [
            ...newestSurveys,
            ...(await prisma.survey.findMany({
              where: { id: { in: missingSurveyIds }, workspaceId, ...liveAppSurveyWhere },
              select: targetingSurveySelect,
            })),
          ]
        : newestSurveys;

    const { refreshBySurveyId, hasAny } = await getInteractionRefresh(workspaceId, surveys);

    // Only the workspace CSS: a survey's own CSS comes with the survey when it is fetched.
    const customCss = await resolveRespondentCustomCss({
      workspaceCustomCss: workspaceData.defaultBrandKit.customCss,
      allowStyleOverwrite: workspaceData.defaultBrandKit.styling?.allowStyleOverwrite,
      surveys: [],
    });

    return {
      workspace: {
        id: workspaceData.id,
        organizationId: workspaceData.organizationId,
        appSetupCompleted: workspaceData.appSetupCompleted,
        workspaceSettings: buildWorkspaceSettings(workspaceData, customCss.workspace),
      },
      surveys: surveys.map(({ segment, displayPercentage, ...survey }) => {
        const interactionRefresh = hasAny ? refreshBySurveyId[survey.id] : undefined;
        return {
          ...survey,
          displayPercentage: Number(displayPercentage) || null,
          segment: segment ? { id: segment.id, hasFilters: segmentHasFilters(segment) } : null,
          ...(interactionRefresh ? { interactionRefresh } : {}),
        };
      }),
      actionClasses: workspaceData.actionClasses,
      creatives,
    };
  } catch (error) {
    if (error instanceof ResourceNotFoundError) throw error;

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      logger.error({ err: loggableError(error) }, "Database error in getTargetingListData");
      throw new DatabaseError(`Database error when fetching the Targeting list for ${workspaceId}`);
    }

    logger.error({ err: loggableError(error) }, "Unexpected error in getTargetingListData");
    throw error;
  }
};
