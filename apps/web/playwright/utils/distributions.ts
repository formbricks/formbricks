import { type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import type { UsersFixture } from "../fixtures/users";
import { waitForAuthzedOutbox } from "./authzed";
import { openTextQuestion } from "./link-survey";
import { type TLegacyQuestions, seedPublishedSurvey } from "./seed";
import { tableRow } from "./table-toolbar";

// Helpers for the Distributions specs: a published link survey, its tab and its list.

export const DISTRIBUTIONS_TABLE = "distributions-list-table";

export const DISTRIBUTION_QUESTION = openTextQuestion("What brought you here?");

/** A user with a published link survey of one open question, and a way to add active Links to it. */
export const seedDistributionsSurvey = async (users: UsersFixture) => {
  const user = await users.create();
  const { workspaceId } = user;
  if (!workspaceId) throw new Error("The user fixture did not seed a workspace");
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId: user.id,
    type: "link",
    elements: [DISTRIBUTION_QUESTION] as unknown as TLegacyQuestions,
  });
  await waitForAuthzedOutbox([surveyId]);
  const addLink = (name: string) =>
    prisma.distribution.create({
      data: { name, type: "link", status: "active", surveyId, workspaceId },
      select: { id: true },
    });
  return { user, workspaceId, surveyId, addLink };
};

/** Opens a survey's Distributions tab and waits for its list. */
export const openDistributionsTab = async (page: Page, workspaceId: string, surveyId: string) => {
  await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/distributions`);
  await expect(tableRow(page, DISTRIBUTIONS_TABLE, "Survey link")).toBeVisible();
};
