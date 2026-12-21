import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { createUserWithApiKey } from "./utils/api-key";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { CARD_TIMEOUT, answer, answerBox, expectEndingCard, openTextQuestion } from "./utils/link-survey";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

/**
 * Links handed out before Distributions (ENG-8343) keep opening their survey once the link page runs on
 * the survey's Survey link: the plain `/s/<surveyId>` link, a single-use link, a personal link and a pretty
 * URL. The links are minted the way they always were, through the management APIs, so they carry nothing
 * the new release added. The link entry decision itself is covered by `link-entry.integration.test.ts`;
 * this checks the page, the survey bundle and the response post still fit together on it.
 */

const seedSurvey = async (users: Parameters<typeof createUserWithApiKey>[0], data = {}) => {
  const owner = await createUserWithApiKey(users);
  const question = openTextQuestion("What brought you here?");
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId: owner.workspaceId,
    userId: owner.userId,
    elements: [question] as unknown as TLegacyQuestions,
    data,
  });
  await waitForAuthzedOutbox([surveyId]);
  return { ...owner, surveyId, question };
};

const pathOf = (link: string) => {
  const url = new URL(link);
  // Relative to baseURL, so the suite also runs against an app on another host or port.
  return `${url.pathname}${url.search}`;
};

test.describe("Links made before Distributions", () => {
  test("the survey's own link opens it, through its Survey link", async ({ page, users }) => {
    const { surveyId, question } = await seedSurvey(users);

    expect(
      await prisma.distribution.count({ where: { surveyId, isSurveyLink: true, status: "active" } })
    ).toBe(1);

    await page.goto(`/s/${surveyId}`);
    await answer(page, question, "A multi-use answer");
    await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
  });

  test("a single-use link opens the survey its bare link refuses", async ({ page, users }) => {
    const { surveyId, question, apiKey } = await seedSurvey(users, {
      singleUse: { enabled: true, isEncrypted: true },
    });
    const minted = await page.request.get(`/api/v1/management/surveys/${surveyId}/singleUseIds?limit=1`, {
      headers: { "x-api-key": apiKey },
    });
    expect(minted.status(), await minted.text()).toBe(200);
    const [link] = ((await minted.json()) as { data: string[] }).data;

    // Single-use on means "Only people with an invite" on the Survey link.
    expect(await prisma.distribution.findFirst({ where: { surveyId, isSurveyLink: true } })).toMatchObject({
      access: "invite_only",
    });

    await page.goto(`/s/${surveyId}`);
    await expect(page.getByText("This survey can only be taken by invitation.")).toBeVisible({
      timeout: CARD_TIMEOUT,
    });
    await expect(answerBox(page, question)).toHaveCount(0);

    await page.goto(pathOf(link));
    await answer(page, question, "A single-use answer");
    await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
  });

  test("a personal link opens the survey", async ({ page, users }) => {
    const { surveyId, workspaceId, question, apiKey } = await seedSurvey(users);
    const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { contactDirectoryId: true },
    });
    const contact = await prisma.contact.create({
      data: { workspaceId, directoryId: contactDirectoryId },
      select: { id: true },
    });

    const minted = await page.request.get(
      `/api/v2/management/surveys/${surveyId}/contact-links/contacts/${contact.id}`,
      { headers: { "x-api-key": apiKey } }
    );
    // Personal links are an Enterprise feature: without the license there is no link to keep working.
    test.skip(minted.status() === 403, "Contacts are not licensed on this instance");
    expect(minted.status(), await minted.text()).toBe(200);
    const { surveyUrl } = ((await minted.json()) as { data: { surveyUrl: string } }).data;

    await page.goto(pathOf(surveyUrl));
    await answer(page, question, "A personal answer");
    await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
  });

  test("a pretty URL opens the survey at its own link", async ({ page, users }) => {
    const slug = `e2e-${Date.now().toString(36)}`;
    const { surveyId, question } = await seedSurvey(users, { slug });

    // The survey's slug is its Survey link's.
    expect(await prisma.distribution.findFirst({ where: { surveyId, isSurveyLink: true } })).toMatchObject({
      slug,
    });

    await page.goto(`/p/${slug}?lang=default`);
    await expect(page).toHaveURL(new RegExp(`/s/${surveyId}\\?lang=default$`));
    await answer(page, question, "A pretty-URL answer");
    await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
  });
});
