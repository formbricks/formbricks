import { createId } from "@paralleldrive/cuid2";
import { type FrameLocator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { serveFramingPage } from "./utils/framing-page";
import {
  CARD_TIMEOUT,
  SUBMIT_TIMEOUT,
  type TOpenTextQuestion,
  answer,
  answerBox,
  createSurveyOwner,
  expectEndingCard,
  openTextQuestion,
  pollStoredResponse,
  pollStoredResponses,
} from "./utils/link-survey";
import { serveSdkHostPage, showSurveyOnHostPage } from "./utils/sdk-host-page";
import {
  SEEDED_ENDING_HEADLINE,
  type TLegacyQuestions,
  seedHiddenField,
  seedPublishedSurvey,
  seedResponse,
} from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

/**
 * Finishing a survey later in the same browser (ADR 0119). Which key continues which response, and until when,
 * is `link-survey-continuations.integration.test.ts` and `survey-continuations.integration.test.ts`; only a
 * browser proves that the key is kept, also inside another website, and that the survey then opens where the
 * respondent stopped.
 */

const CONTINUE_ROUTE = "**/api/internal/link-survey-continuations";

const seedSurvey = async (users: Parameters<typeof createSurveyOwner>[0]) => {
  const { user, workspaceId } = await createSurveyOwner(users);
  const questions = [
    openTextQuestion("What do you use us for?"),
    openTextQuestion("What would you miss most?"),
    openTextQuestion("What should we change?"),
  ];
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId: user.id,
    elements: questions as unknown as TLegacyQuestions,
  });
  await seedHiddenField({ workspaceId, surveyId, name: "source_code" });
  return { user, workspaceId, surveyId, questions };
};

/** Answers the first question, waits until it is stored, and leaves the page. */
const answerFirstAndLeave = async (page: Page, path: string, surveyId: string, first: TOpenTextQuestion) => {
  await page.goto(path);
  await answer(page, first, "Customer research");
  await pollStoredResponse(surveyId, ({ data }) => data[first.id], "The first answer was not stored").toBe(
    "Customer research"
  );
  await page.goto("about:blank");
};

/** A question added in a page of its own between the first and the second, as an edit in the editor stores it. */
const insertSecondQuestion = async (surveyId: string, question: TOpenTextQuestion) => {
  const survey = await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { blocks: true } });
  const [first, ...rest] = survey.blocks;
  const added = { id: createId(), name: "Added", elements: [question] } as unknown as typeof first;
  await prisma.survey.update({ where: { id: surveyId }, data: { blocks: [first, added, ...rest] } });
};

test.describe("Finish a survey link later", () => {
  test("coming back opens the first unanswered page with the earlier answers, and finishing ends it", async ({
    page,
    users,
  }) => {
    const { surveyId, questions } = await seedSurvey(users);
    const [first, second, third] = questions;
    const continueCalls: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/link-survey-continuations")) continueCalls.push(request.url());
    });

    await answerFirstAndLeave(page, `/s/${surveyId}?source_code=mail`, surveyId, first);
    expect(continueCalls).toEqual([]);
    const [cookie] = (await page.context().cookies()).filter(({ name }) => name.includes("in-progress"));
    expect(cookie).toMatchObject({ httpOnly: true, path: "/" });

    const added = openTextQuestion("How often do you use us?");
    await insertSecondQuestion(surveyId, added);

    await test.step("a link with other values opens on the added page and changes nothing", async () => {
      await page.goto(`/s/${surveyId}?source_code=poster&startAt=${third.id}&${second.id}=prefilled`);
      await expect(answerBox(page, added)).toBeVisible({ timeout: CARD_TIMEOUT });
      expect(continueCalls).toHaveLength(1);
      expect(continueCalls[0]).not.toContain("?");
    });

    await test.step("Back shows the earlier answer, which can be changed", async () => {
      await page.getByRole("button", { name: "Back" }).and(page.locator('[tabindex="0"]')).click();
      await expect(answerBox(page, first)).toHaveValue("Customer research");
      await answer(page, first, "Product research");
    });

    await test.step("the rest is saved to the same response, without another display", async () => {
      await answer(page, added, "Weekly");
      await answer(page, second, "The summary page");
      await answer(page, third, "Nothing");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
      await pollStoredResponses(
        surveyId,
        (responses) => responses.map(({ finished, data }) => ({ finished, data })),
        "The continued answers were not stored in the one response"
      ).toEqual([
        {
          finished: true,
          data: {
            source_code: "mail",
            [first.id]: "Product research",
            [added.id]: "Weekly",
            [second.id]: "The summary page",
            [third.id]: "Nothing",
          },
        },
      ]);
      expect(await prisma.display.count({ where: { surveyId } })).toBe(1);
    });

    await test.step("opened again, the survey starts empty", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(answerBox(page, first)).toHaveValue("", { timeout: CARD_TIMEOUT });
      expect(continueCalls).toHaveLength(1);
    });
  });

  test("a failed load is repeated once, then says so instead of starting empty", async ({ page, users }) => {
    const { surveyId, questions } = await seedSurvey(users);
    const [first, second] = questions;
    await answerFirstAndLeave(page, `/s/${surveyId}`, surveyId, first);
    let calls = 0;
    await page.route(CONTINUE_ROUTE, async (route) => {
      calls += 1;
      await route.fulfill({ status: 500, contentType: "application/problem+json", body: "{}" });
    });

    await page.goto(`/s/${surveyId}`);

    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect(tryAgain).toBeVisible({ timeout: CARD_TIMEOUT });
    expect(calls).toBe(2);
    await expect(answerBox(page, first)).toHaveCount(0);

    await page.unroute(CONTINUE_ROUTE);
    await tryAgain.click();
    await expect(answerBox(page, second)).toBeVisible({ timeout: CARD_TIMEOUT });
  });

  test("deleting a response in progress warns first, one or several, and its respondent then starts empty", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, surveyId, questions } = await seedSurvey(users);
    const [first] = questions;
    await seedResponse({ surveyId, data: { [first.id]: "Finished long ago" } });
    await answerFirstAndLeave(page, `/s/${surveyId}`, surveyId, first);

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/responses`);
    const table = page.getByTestId("response-table");
    const inProgressRow = table.getByRole("row").filter({ hasText: "Customer research" });
    const finishedRow = table.getByRole("row").filter({ hasText: "Finished long ago" });
    const bulkDelete = page.getByRole("button", { name: "Delete", exact: true });
    const dialog = page.getByRole("dialog").filter({ hasText: "This action cannot be undone" });
    const warning = dialog.getByText(/in progress/);

    await test.step("bulk delete warns only when the selection holds the response in progress", async () => {
      await clickUntilVisible(finishedRow.getByRole("checkbox"), bulkDelete);
      await bulkDelete.click();
      await expect(dialog.getByRole("button", { name: /^Delete/ })).toBeEnabled();
      await expect(warning).toHaveCount(0);
      await dialog.getByRole("button", { name: "Cancel" }).click();

      await inProgressRow.getByRole("checkbox").click();
      await bulkDelete.click();
      await expect(warning).toHaveText(/^At least one of these responses is in progress\./);
      await dialog.getByRole("button", { name: "Cancel" }).click();
    });

    await test.step("the response card warns, and still deletes", async () => {
      const deleteResponse = page.getByRole("button", { name: "Delete response" });
      await clickUntilVisible(inProgressRow, deleteResponse);
      await deleteResponse.click();
      await expect(warning).toHaveText(/^This response is in progress\./);
      await dialog.getByRole("button", { name: "Delete response" }).click();
      await expect(inProgressRow).toHaveCount(0);
      await expect(finishedRow).toHaveCount(1);
    });

    await test.step("the respondent's next visit starts empty", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(answerBox(page, first)).toHaveValue("", { timeout: CARD_TIMEOUT });
    });
  });

  test("a survey embedded in another website continues there", async ({ browser, users }, testInfo) => {
    const { surveyId, questions } = await seedSurvey(users);
    const [first, second] = questions;
    const surveyUrl = new URL(`/s/${surveyId}?embed=true`, testInfo.project.use.baseURL).href;
    const site = await serveFramingPage(surveyUrl);
    // Browsers keep a cookie inside another site only over HTTPS, or on localhost. The header is what a proxy
    // that ends TLS sends, and makes the server set the cookie it sets there.
    const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-proto": "https" } });
    try {
      const host = await context.newPage();
      const open = async (): Promise<FrameLocator> => {
        await host.goto(site.origin);
        return host.frameLocator("iframe[title=survey]");
      };
      const box = (frame: FrameLocator, question: TOpenTextQuestion) =>
        frame.getByRole("textbox", { name: question.headline.default });

      const frame = await open();
      await box(frame, first).fill("Customer research", { timeout: CARD_TIMEOUT });
      await frame
        .getByRole("button", { name: /^(Next|Finish)$/ })
        .and(frame.locator('[tabindex="0"]'))
        .click();
      await pollStoredResponse(
        surveyId,
        ({ data }) => data[first.id],
        "The embedded survey's answer was not stored"
      ).toBe("Customer research");
      await host.goto("about:blank");

      await expect(box(await open(), second)).toBeVisible({ timeout: CARD_TIMEOUT });
      expect(await prisma.response.count({ where: { surveyId } })).toBe(1);
    } finally {
      await context.close();
      await site.close();
    }
  });
});

test.describe("Finish a website survey later", () => {
  test("switched on in the editor, the survey continues when the visitor comes back to the website", async ({
    page,
    users,
    baseURL,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const questions = [openTextQuestion("What brings you here?"), openTextQuestion("What is missing?")];
    const [first, second] = questions;
    const { id: surveyId, actionKey } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      type: "app",
      elements: questions as unknown as TLegacyQuestions,
    });
    if (!actionKey || !baseURL) throw new Error("The survey has no action key, or the project no base URL");

    await test.step("Response options allow it", async () => {
      await user.login();
      await openSeededSurveyInEditor(page, { workspaceId, surveyId });
      // The tabs render on the server; the preview draws the survey once the editor can handle clicks.
      await expect(page.locator("#survey-preview").getByText(first.headline.default)).toBeVisible();
      const optionsCard = page.getByText("Response options", { exact: true });
      await clickUntilVisible(page.getByRole("button", { name: "Settings", exact: true }), optionsCard);
      const finishLater = page.getByRole("switch", { name: /Allow respondents to finish later/ });
      await clickUntilVisible(optionsCard, finishLater);
      await finishLater.click();
      await page.getByRole("combobox", { name: "Incomplete survey responses" }).click();
      await page.getByRole("option", { name: "24 hours" }).click();
      await page.locator("[data-save-button]").click();
      await expect(page.getByText("Changes saved")).toBeVisible();
      const stored = await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } });
      expect(stored.finishLater).toEqual({ enabled: true, duration: "24h" });
    });

    const website = await serveSdkHostPage({
      appUrl: baseURL,
      getWorkspaceId: () => workspaceId,
      scriptPath: "/js/sdk/web.umd.cjs",
    });
    const urls: string[] = [];
    page.on("request", (request) => urls.push(request.url()));
    const heldKey = () =>
      page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem("formbricks-js") ?? "{}") as {
          user?: { data?: { responsesInProgress?: { key: string }[] } };
        };
        return saved.user?.data?.responsesInProgress?.[0]?.key ?? null;
      });

    try {
      await showSurveyOnHostPage(page, website.url, actionKey);
      await answer(page, first, "Customer research");
      await expect.poll(heldKey, { timeout: SUBMIT_TIMEOUT }).not.toBeNull();
      const key = (await heldKey()) ?? "";
      await page.goto("about:blank");

      await test.step("back on the website, it opens on the next question", async () => {
        await showSurveyOnHostPage(page, website.url, actionKey);
        await expect(answerBox(page, second)).toBeVisible({ timeout: CARD_TIMEOUT });
        await answer(page, second, "Nothing");
        await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
      });

      await pollStoredResponses(
        surveyId,
        (responses) => responses.map(({ finished, data }) => ({ finished, data })),
        "The continued answer was not stored in the one response"
      ).toEqual([{ finished: true, data: { [first.id]: "Customer research", [second.id]: "Nothing" } }]);
      expect(await prisma.display.count({ where: { surveyId } })).toBe(1);
      expect(urls.filter((url) => url.includes(key))).toEqual([]);

      await test.step("once finished, it starts empty", async () => {
        await expect.poll(heldKey).toBeNull();
        await showSurveyOnHostPage(page, website.url, actionKey);
        await expect(answerBox(page, first)).toHaveValue("", { timeout: CARD_TIMEOUT });
      });
    } finally {
      await website.close();
    }
  });
});
