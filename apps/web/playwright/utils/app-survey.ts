import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { type TShowConditionGroup } from "@formbricks/types/show-conditions";
import { type UserFixture, type UsersFixture } from "../fixtures/users";
import { type TLegacyQuestions, seedPublishedSurvey } from "./seed";

/**
 * Self-seeding helper for app-survey widget specs.
 *
 * Provisions a workspace plus a published app survey wired to a code action, all
 * through Prisma (`seedPublishedSurvey`), so a spec does not have to drive the survey
 * editor UI to get a survey on a host page.
 *
 * Widget placement and overlay live on the Workspace, not the Survey (see
 * `packages/database/schema/main.prisma` `WidgetPlacement` / `SurveyOverlay`), so the
 * caller picks them here.
 */

export interface SeededAppSurvey {
  workspaceId: string;
  surveyId: string;
  /** `key` of the code action that triggers the survey — pass to `formbricks.track()`. */
  actionKey: string;
  /** The workspace owner, for a spec that also needs a session (`user.login()`). */
  user: UserFixture;
}

export interface SeedAppSurveyOptions {
  overlay?: "none" | "light" | "dark";
  placement?: "bottomRight" | "bottomLeft" | "topRight" | "topLeft" | "center";
  /** Show conditions the survey is checked against when its trigger fires (ENG-3926). */
  showConditions?: TShowConditionGroup;
  /** The survey's questions, in the legacy shape. Defaults to `seedPublishedSurvey`'s one open text. */
  elements?: TLegacyQuestions;
}

/**
 * Seeds a workspace user plus one published app survey triggered by a code action. The
 * survey re-displays on every trigger (see `seedPublishedSurvey`), so a spec can open it
 * repeatedly without recontact rules getting in the way.
 */
export const seedAppSurvey = async (
  users: UsersFixture,
  options: SeedAppSurveyOptions = {}
): Promise<SeededAppSurvey> => {
  const { overlay = "none", placement = "bottomRight", showConditions, elements } = options;

  const user = await users.create({ skipSurveySeed: true });
  const workspaceId = user.workspaceId;
  if (!workspaceId) {
    throw new Error("users.create() did not return a workspaceId");
  }

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { placement, overlay, clickOutsideClose: true },
  });

  const survey = await seedPublishedSurvey({
    workspaceId,
    userId: user.id,
    type: "app",
    name: "App survey (non-blocking widget spec)",
    ...(elements && { elements }),
    ...(showConditions && {
      data: { showConditions: showConditions as unknown as Prisma.InputJsonValue },
    }),
  });
  if (!survey.actionKey) throw new Error("seedPublishedSurvey did not return an action key");

  return { workspaceId, actionKey: survey.actionKey, surveyId: survey.id, user };
};
