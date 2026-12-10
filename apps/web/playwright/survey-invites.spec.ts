import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { createUserWithApiKey } from "./utils/api-key";
import { i18nValue } from "./utils/kitchen-sink";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

/**
 * **Survey invites: continuing an unfinished invite (ADR 0090, spec 5.1, Testing Decisions seam 4).**
 *
 * Only a browser proves the call that opens an invite and the survey component together: an invite made
 * through the API, its first block answered, the link opened again in the same browser and in a second
 * one that shares nothing with the first, both on the right block with the earlier answer shown and
 * without the welcome card, the response completed there, and "already answered" in both.
 */

const WELCOME = "Tell us about your delivery";
const ORDER_QUESTION = "What did you order?";
const DELIVERY_QUESTION = "How was the delivery?";
const ALREADY_ANSWERED = "The survey has already been answered.";
const PLACEHOLDER = "Type your answer here...";

const openText = (headline: string) => ({
  id: createId(),
  type: "openText",
  headline: i18nValue(headline),
  placeholder: i18nValue(PLACEHOLDER),
  required: true,
  inputType: "text",
  charLimit: { enabled: false },
});

/** The renderer's card of the block at `index` (`#questionCard--1` is the welcome card). */
const card = (page: Page, index: number) => page.locator(`#questionCard-${String(index)}`);

/** Another site: a page on its own origin that shows `url` in an iframe. */
const serveFramingPage = async (url: string): Promise<{ origin: string; close: () => Promise<void> }> => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      `<!doctype html><html><head><title>Customer site</title></head><body>` +
        `<iframe title="survey" src="${url}" width="800" height="700"></iframe></body></html>`
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

/** The invite's response once the survey has saved it, polled: saves are queued in the browser. */
const waitForResponse = async (inviteId: string, matches: (data: Record<string, unknown>) => boolean) => {
  await expect
    .poll(
      async () => {
        const response = await prisma.response.findUnique({
          where: { inviteId },
          select: { data: true, finished: true },
        });
        return response && matches(response.data as Record<string, unknown>) ? response.finished : null;
      },
      { timeout: 30000, message: "The invite's response was not saved" }
    )
    .not.toBeNull();
};

test.describe("Survey invites @slow", () => {
  test("an unfinished invite continues in any browser, and a completed one says so in both", async ({
    page,
    browser,
    users,
    request,
  }) => {
    const { userId, workspaceId, apiKey } = await createUserWithApiKey(users);
    const orderQuestion = openText(ORDER_QUESTION);
    const deliveryQuestion = openText(DELIVERY_QUESTION);
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId,
      name: "Delivery feedback",
      elements: [orderQuestion, deliveryQuestion] as unknown as TLegacyQuestions,
      data: {
        welcomeCard: {
          enabled: true,
          headline: i18nValue(WELCOME),
          buttonLabel: i18nValue("Start"),
          timeToFinish: false,
          showResponseCount: false,
        },
      },
    });

    const invite = await test.step("make an invite through the API", async () => {
      const response = await request.post(`/api/v3/surveys/${survey.id}/invites`, {
        headers: { "content-type": "application/json", "x-api-key": apiKey },
        data: { invites: [{ externalReference: "order-1001" }] },
      });
      expect(response.status()).toBe(201);
      const body = (await response.json()) as { data: { id: string; link: string }[] };
      // The link is built on the public domain; the test opens its path on the server under test.
      const made = { id: body.data[0].id, path: new URL(body.data[0].link).pathname };
      expect(made.path).toMatch(/^\/i\/[0-9A-Za-z]{22}$/);
      return made;
    });

    await test.step("open the link and answer the first block", async () => {
      await page.goto(invite.path);
      // A heading, not text: under load Next streams the <title>, which starts with WELCOME, into the body.
      await expect(page.getByRole("heading", { name: WELCOME })).toBeVisible({ timeout: 30000 });
      await page.getByRole("button", { name: "Start" }).click();
      await card(page, 0).getByPlaceholder(PLACEHOLDER).fill("A blue bicycle");
      await card(page, 0).getByRole("button", { name: "Next" }).click();
      await expect(card(page, 1).getByText(DELIVERY_QUESTION)).toBeVisible();
      await waitForResponse(invite.id, (data) => data[orderQuestion.id] === "A blue bicycle");
    });

    /** Opens the link in `respondentPage` and checks it continues on the second block with the earlier answer. */
    const expectContinued = async (respondentPage: Page) => {
      await respondentPage.goto(invite.path);
      await expect(card(respondentPage, 1).getByText(DELIVERY_QUESTION)).toBeVisible({ timeout: 30000 });
      await expect(respondentPage.getByRole("heading", { name: WELCOME })).toBeHidden();
      await card(respondentPage, 1).getByRole("button", { name: "Back" }).click();
      await expect(card(respondentPage, 0).getByPlaceholder(PLACEHOLDER)).toHaveValue("A blue bicycle");
      await card(respondentPage, 0).getByRole("button", { name: "Next" }).click();
      await expect(card(respondentPage, 1).getByText(DELIVERY_QUESTION)).toBeVisible();
    };

    await test.step("open the link again in the same browser", async () => {
      await expectContinued(page);
    });

    await test.step("shown in an iframe on another site, it continues the same way", async () => {
      const inviteUrl = new URL(invite.path, test.info().project.use.baseURL).href;
      const site = await serveFramingPage(inviteUrl);
      const framingContext = await browser.newContext();
      try {
        const host = await framingContext.newPage();
        await host.goto(site.origin);
        const frame = host.frameLocator("iframe[title=survey]");
        await expect(frame.locator("#questionCard-1").getByText(DELIVERY_QUESTION)).toBeVisible({
          timeout: 30000,
        });
      } finally {
        await framingContext.close();
        await site.close();
      }
    });

    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();

      await test.step("open it in a second browser that shares nothing with the first, and complete it", async () => {
        await expectContinued(secondPage);
        // Continuing depends on the link alone: the invite page sets no cookie and keeps nothing.
        expect(await secondContext.cookies()).toEqual([]);
        expect(
          await secondPage.evaluate(() => window.localStorage.length + window.sessionStorage.length)
        ).toBe(0);
        await card(secondPage, 1).getByPlaceholder(PLACEHOLDER).fill("On time");
        await card(secondPage, 1).getByRole("button", { name: "Finish" }).click();
        await expect(secondPage.getByText(SEEDED_ENDING_HEADLINE)).toBeVisible({ timeout: 60000 });
        await expect
          .poll(
            async () => (await prisma.response.findUnique({ where: { inviteId: invite.id } }))?.finished,
            {
              timeout: 30000,
            }
          )
          .toBe(true);
      });

      await test.step("both browsers now see that it was already answered", async () => {
        await secondPage.goto(invite.path);
        await expect(secondPage.getByText(ALREADY_ANSWERED)).toBeVisible({ timeout: 30000 });
        await page.goto(invite.path);
        await expect(page.getByText(ALREADY_ANSWERED)).toBeVisible({ timeout: 30000 });
      });
    } finally {
      await secondContext.close();
    }

    const stored = await prisma.response.findUniqueOrThrow({
      where: { inviteId: invite.id },
      select: { data: true },
    });
    expect(stored.data).toMatchObject({
      [orderQuestion.id]: "A blue bicycle",
      [deliveryQuestion.id]: "On time",
    });
  });
});
