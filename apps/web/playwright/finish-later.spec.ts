import { createId } from "@paralleldrive/cuid2";
import { type FrameLocator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { serveFramingPage } from "./utils/framing-page";
import {
  CARD_TIMEOUT,
  type TOpenTextQuestion,
  answer,
  answerBox,
  createSurveyOwner,
  expectEndingCard,
  openTextQuestion,
  pollStoredResponse,
  pollStoredResponses,
} from "./utils/link-survey";
import {
  SEEDED_ENDING_HEADLINE,
  type TLegacyQuestions,
  seedHiddenField,
  seedPublishedSurvey,
  seedResponse,
} from "./utils/seed";

/**
 * Finishing a survey link later in the same browser (ADR 0119). Which key continues which response, and until
 * when, is `link-survey-continuations.integration.test.ts`; only a browser proves that the cookie is kept,
 * also inside another website, and that the page then opens where the respondent stopped.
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

/** The answer to the create, which brings the cookie: the row is stored a moment before the browser has it. */
const waitForCreate = (page: Page) =>
  page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith("/responses")
  );

/** Answers the first question, waits until it is stored, and leaves the page. */
const answerFirstAndLeave = async (page: Page, path: string, surveyId: string, first: TOpenTextQuestion) => {
  const created = waitForCreate(page);
  await page.goto(path);
  await answer(page, first, "Customer research");
  await created;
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

  test("another answer clicked in the same email replaces the first, and a reload keeps what was changed since", async ({
    page,
    users,
  }) => {
    const { surveyId, questions } = await seedSurvey(users);
    const [first, second, third] = questions;
    await prisma.survey.update({ where: { id: surveyId }, data: { isAnonymizeResponsesEnabled: true } });
    const emailLink = (value: string) => `/s/${surveyId}?${first.id}=${value}&skipPrefilled=true`;
    const expectStored = (answers: Record<string, string>) =>
      pollStoredResponses(
        surveyId,
        (responses) => responses.map(({ data }) => data),
        "The click was not stored in the one response"
      ).toEqual([answers]);
    const created = waitForCreate(page);
    await page.goto(emailLink("4"));
    await created;
    await answer(page, second, "The summary page");
    await expectStored({ [first.id]: "4", [second.id]: "The summary page" });
    await page.goto("about:blank");

    await test.step("a click on 2 is stored at once and opens where the respondent stopped", async () => {
      await page.goto(emailLink("2"));
      await expect(answerBox(page, third)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expectStored({ [first.id]: "2", [second.id]: "The summary page" });
    });

    await test.step("changed to 3 in the survey, a reload and another click on 2 keep the 3", async () => {
      await page.getByRole("button", { name: "Back" }).and(page.locator('[tabindex="0"]')).click();
      await expect(answerBox(page, second)).toBeVisible();
      await page.getByRole("button", { name: "Back" }).and(page.locator('[tabindex="0"]')).click();
      await expect(answerBox(page, first)).toHaveValue("2");
      await answer(page, first, "3");
      await expectStored({ [first.id]: "3", [second.id]: "The summary page" });

      for (const visit of [() => page.reload(), () => page.goto(emailLink("2"))]) {
        const continued = page.waitForResponse(CONTINUE_ROUTE);
        await visit();
        await continued;
        await expect(answerBox(page, third)).toBeVisible({ timeout: CARD_TIMEOUT });
        await expectStored({ [first.id]: "3", [second.id]: "The summary page" });
      }
    });

    await test.step("without skipPrefilled another answer in the link is ignored", async () => {
      await page.goto(`/s/${surveyId}?${first.id}=5`);
      await answer(page, third, "Nothing");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
      await expectStored({
        [first.id]: "3",
        [second.id]: "The summary page",
        [third.id]: "Nothing",
      });
    });
  });

  test("a new click is stored in the language the response was started in", async ({ page, users }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const [english, german] = await Promise.all(
      ["en", "de"].map((code) =>
        prisma.language.create({ data: { code, workspaceId }, select: { id: true } })
      )
    );
    const plan = {
      id: createId(),
      type: "multipleChoiceSingle",
      headline: { default: "Which plan?", de: "Welcher Tarif?" },
      required: true,
      choices: [
        { id: "monthly", label: { default: "Monthly", de: "Monatlich" } },
        { id: "yearly", label: { default: "Yearly", de: "Jährlich" } },
      ],
    };
    const reason = {
      ...openTextQuestion("Why?"),
      headline: { default: "Why?", de: "Warum?" },
    };
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [plan, reason] as unknown as TLegacyQuestions,
      data: {
        languages: {
          create: [
            { languageId: english.id, default: true, enabled: true },
            { languageId: german.id, default: false, enabled: true },
          ],
        },
      },
    });
    const pollPlan = () =>
      pollStoredResponse(surveyId, ({ data }) => data[plan.id], "The clicked plan was not stored");

    const created = waitForCreate(page);
    await page.goto(`/s/${surveyId}?lang=de&${plan.id}=monthly&skipPrefilled=true`);
    await created;
    await pollPlan().toBe("Monatlich");
    await page.goto(`/s/${surveyId}?lang=en&${plan.id}=yearly&skipPrefilled=true`);

    await pollPlan().toBe("Jährlich");
    await expect(page.getByRole("textbox", { name: "Warum?" })).toBeVisible({ timeout: CARD_TIMEOUT });
  });

  test("offline support and a preview never continue, and ask for no key", async ({ page, users }) => {
    const { surveyId, questions } = await seedSurvey(users);
    const [first, second] = questions;
    const continueCalls: string[] = [];
    const creates: { requestContinueKey?: boolean }[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/link-survey-continuations")) continueCalls.push(request.url());
      if (request.method() === "POST" && /\/responses$/.test(request.url())) {
        creates.push(request.postDataJSON() as { requestContinueKey?: boolean });
      }
    });

    await test.step("offline support saves without a key", async () => {
      await answerFirstAndLeave(page, `/s/${surveyId}?offlineSupport=true`, surveyId, first);
      expect(creates).toHaveLength(1);
      expect(creates[0].requestContinueKey).toBeUndefined();
      expect((await page.context().cookies()).filter(({ name }) => name.includes("in-progress"))).toEqual([]);
    });

    // Now the browser holds a key, which neither page may use.
    const created = waitForCreate(page);
    await page.goto(`/s/${surveyId}`);
    await answer(page, first, "With a key");
    await created;
    expect((await page.context().cookies()).some(({ name }) => name.includes("in-progress"))).toBe(true);
    expect(creates).toHaveLength(2);

    await test.step("a preview starts empty and saves nothing", async () => {
      await page.goto(`/s/${surveyId}?preview=true`);
      await expect(answerBox(page, first)).toHaveValue("", { timeout: CARD_TIMEOUT });
      await answer(page, first, "Preview");
      await expect(answerBox(page, second)).toBeVisible();
      expect(creates).toHaveLength(2);
    });

    await test.step("offline support keeps to its own copy in the browser", async () => {
      await page.goto(`/s/${surveyId}?offlineSupport=true`);
      await expect(answerBox(page, first).or(answerBox(page, second)).first()).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
    });
    expect(continueCalls).toEqual([]);
  });

  test("a browser that refuses the cookie works as before: each visit starts empty", async ({
    page,
    users,
  }, testInfo) => {
    const { surveyId, questions } = await seedSurvey(users);
    const [first, second] = questions;
    const surveyUrl = new URL(`/s/${surveyId}?embed=true`, testInfo.project.use.baseURL).href;
    // Over plain HTTP the cookie is SameSite=Lax, which the browser refuses inside another website.
    const site = await serveFramingPage(surveyUrl);
    try {
      for (const visits of [1, 2]) {
        await page.goto(site.origin);
        const frame = page.frameLocator("iframe[title=survey]");
        const box = frame.getByRole("textbox", { name: first.headline.default });
        await expect(box).toHaveValue("", { timeout: CARD_TIMEOUT });
        await box.fill("Customer research");
        await frame
          .getByRole("button", { name: /^(Next|Finish)$/ })
          .and(frame.locator('[tabindex="0"]'))
          .click();
        await expect(frame.getByRole("textbox", { name: second.headline.default })).toBeVisible();
        await pollStoredResponses(
          surveyId,
          (responses) => responses.length,
          "The visit was not stored in a response of its own"
        ).toBe(visits);
      }
      expect((await page.context().cookies()).filter(({ name }) => name.includes("in-progress"))).toEqual([]);
    } finally {
      await site.close();
    }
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

      const created = waitForCreate(host);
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
      await created;
      await host.goto("about:blank");

      await expect(box(await open(), second)).toBeVisible({ timeout: CARD_TIMEOUT });
      expect(await prisma.response.count({ where: { surveyId } })).toBe(1);
    } finally {
      await context.close();
      await site.close();
    }
  });
});
