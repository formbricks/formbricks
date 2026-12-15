import "server-only";
import { prisma } from "@formbricks/database";
import {
  type TWorkflowDefinition,
  type TWorkflowRunContext,
  WORKFLOW_TRIGGERS,
  ZResponseCompletedTriggerConfig,
} from "@formbricks/workflows";
import { WEBAPP_URL } from "@/lib/constants";
import { getResponse } from "@/lib/response/service";
import { getSurvey } from "@/lib/survey/service";
import { isSurveyOutboundAllowed } from "@/lib/survey/visibility/outbound";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { buildWorkflowResponseRunData } from "@/modules/ee/workflows/lib/response-variables";
import type { TIsSurveyHidden } from "./test-run-response";

/** The newest completed response of a survey (what a real run would fire on), else its newest one. */
const findNewestResponseId = async (surveyId: string): Promise<string | null> => {
  const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  const finished = await prisma.response.findFirst({
    where: { surveyId, finished: true },
    orderBy,
    select: { id: true },
  });
  if (finished) return finished.id;
  const any = await prisma.response.findFirst({ where: { surveyId }, orderBy, select: { id: true } });
  return any?.id ?? null;
};

/**
 * The `response.<id>` Variables "Send test request" renders a Response completed workflow's step with
 * (ADR 0089): those of the trigger survey's newest completed response, else its newest one, as a run
 * would read them. None when the workflow has another trigger, the survey has no response, is not in
 * the workflow's workspace, can't be read by the caller (ENG-3282), or is restricted, since a run
 * forwards no restricted survey's data either (ENG-3283).
 */
export const loadTestRequestResponseData = async (
  { workspaceId, definition }: { workspaceId: string; definition: TWorkflowDefinition },
  isSurveyHidden: TIsSurveyHidden
): Promise<TWorkflowRunContext["response"]> => {
  const trigger = definition.trigger;
  if (trigger?.triggerType !== WORKFLOW_TRIGGERS.RESPONSE_COMPLETED) return undefined;
  const config = ZResponseCompletedTriggerConfig.safeParse(trigger.config);
  if (!config.success) return undefined;
  const { surveyId } = config.data;

  if (await isSurveyHidden({ workspaceId, surveyId })) return undefined;
  const survey = await getSurvey(surveyId);
  if (survey?.workspaceId !== workspaceId || !isSurveyOutboundAllowed(survey)) return undefined;

  const responseId = await findNewestResponseId(surveyId);
  const response = responseId ? await getResponse(responseId, { withInviteId: true }) : null;
  if (response?.surveyId !== surveyId) return undefined;

  const isContactsEnabled = await getIsContactsEnabled(await getOrganizationIdFromWorkspaceId(workspaceId));
  return buildWorkflowResponseRunData({
    survey,
    response,
    workspaceId,
    webappUrl: WEBAPP_URL,
    isContactsEnabled,
  });
};
