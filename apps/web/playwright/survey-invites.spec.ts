import { createId } from "@paralleldrive/cuid2";
import { type Page, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "@formbricks/database";
import { ZClientResponseUpdateInput } from "@formbricks/types/responses";
import { test } from "./lib/fixtures";
import { createUserWithApiKey } from "./utils/api-key";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { i18nValue } from "./utils/kitchen-sink";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

/**
 * **Survey invites: continuing an unfinished invite (ADR 0090, spec 5.1, Testing Decisions seam 4).**
 *
 * Only a browser proves the call that opens an invite and the survey component together: an invite made
 * through the API, its first block answered, the link opened again in the same browser and in a second
 * one that shares nothing with the first, both on the right block with the earlier answer shown and
 * without the welcome card, the response completed there, and "already answered" in both.
 *
 * A Link's invites in the app (ENG-8350): Generate links makes the invites and downloads their links, a
 * revoked invite shows as Revoked, and its link no longer opens the survey. Which actions a row offers is
 * unit-tested in `invite-row-menu.test.ts`.
 */

const INVITES_TABLE = "invites-list-table";

const WELCOME = "Tell us about your delivery";
const ORDER_QUESTION = "What did you order?";
const DELIVERY_QUESTION = "How was the delivery?";
const COLOR_QUESTION = "Which colors did you order?";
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
    const colorQuestion = {
      id: createId(),
      type: "multipleChoiceMulti",
      headline: i18nValue(COLOR_QUESTION),
      required: true,
      choices: [
        { id: "blue", label: i18nValue("Blue") },
        { id: "other", label: i18nValue("Other") },
      ],
      otherOptionPlaceholder: i18nValue("Write another color"),
    };
    const survey = await seedPublishedSurvey({
      workspaceId,
      userId,
      name: "Delivery feedback",
      elements: [orderQuestion, colorQuestion, deliveryQuestion] as unknown as TLegacyQuestions,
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
      // Every invite belongs to a Link; this one to the Survey link, which the survey has from the start.
      const surveyLink = await prisma.distribution.findFirstOrThrow({
        where: { surveyId: survey.id, isSurveyLink: true },
        select: { id: true },
      });
      const response = await request.post(`/api/v3/surveys/${survey.id}/invites`, {
        headers: { "content-type": "application/json", "x-api-key": apiKey },
        data: { distributionId: surveyLink.id, invites: [{ externalReference: "order-1001" }] },
      });
      expect(response.status()).toBe(201);
      const body = (await response.json()) as { data: { id: string; link: string }[] };
      // The link is built on the public domain; the test opens its path on the server under test.
      const made = { id: body.data[0].id, path: new URL(body.data[0].link).pathname };
      expect(made.path).toMatch(/^\/i\/[0-9A-Za-z]{22}$/);
      return made;
    });

    await test.step("answer text and indistinguishable fixed/write-in labels", async () => {
      await page.goto(invite.path);
      await expect(page.getByRole("heading", { name: WELCOME, exact: true })).toBeVisible({ timeout: 30000 });
      await page.getByRole("button", { name: "Start" }).click();
      await card(page, 0).getByPlaceholder(PLACEHOLDER).fill("A blue bicycle");
      await card(page, 0).getByRole("button", { name: "Next" }).click();
      for (const label of ["Blue", "Other"]) {
        const input = card(page, 1).getByRole("checkbox", { name: label, exact: true });
        await card(page, 1).getByText(label, { exact: true }).click();
        await expect(input).toBeChecked();
      }
      await card(page, 1).getByPlaceholder("Write another color").fill("Blue");
      await card(page, 1).getByRole("button", { name: "Next" }).click();
      await expect(card(page, 2).getByText(DELIVERY_QUESTION)).toBeVisible();
      await waitForResponse(
        invite.id,
        (data) =>
          data[orderQuestion.id] === "A blue bicycle" &&
          JSON.stringify(data[colorQuestion.id]) === JSON.stringify(["Blue", "Blue"])
      );
      const stored = await prisma.response.findUniqueOrThrow({ where: { inviteId: invite.id } });
      expect(stored.meta.choiceIds).toEqual({ [colorQuestion.id]: ["blue", "other"] });
    });

    /** A fresh renderer restores both values and their collected identities from the invite alone. */
    const expectContinued = async (respondentPage: Page) => {
      await respondentPage.goto(invite.path);
      await expect(card(respondentPage, 2).getByText(DELIVERY_QUESTION)).toBeVisible({ timeout: 30000 });
      await expect(respondentPage.getByRole("heading", { name: WELCOME, exact: true })).toBeHidden();
      await card(respondentPage, 2).getByRole("button", { name: "Back" }).click();
      await expect(
        card(respondentPage, 1).getByRole("checkbox", { name: "Blue", exact: true })
      ).toBeChecked();
      await expect(
        card(respondentPage, 1).getByRole("checkbox", { name: "Other", exact: true })
      ).toBeChecked();
      await expect(card(respondentPage, 1).getByPlaceholder("Write another color")).toHaveValue("Blue");
      await card(respondentPage, 1).getByRole("button", { name: "Back" }).click();
      await expect(card(respondentPage, 0).getByPlaceholder(PLACEHOLDER)).toHaveValue("A blue bicycle");
      await card(respondentPage, 0).getByRole("button", { name: "Next" }).click();
      const [continuedWrite] = await Promise.all([
        respondentPage.waitForRequest((request) => {
          if (request.method() !== "PUT" || !request.url().includes("/client/")) return false;
          const parsed = ZClientResponseUpdateInput.safeParse(request.postDataJSON());
          return parsed.success && parsed.data.data?.[colorQuestion.id] !== undefined;
        }),
        card(respondentPage, 1).getByRole("button", { name: "Next" }).click(),
      ]);
      // Assert the renderer's wire output too: the server preserving existing metadata cannot mask loss.
      expect(ZClientResponseUpdateInput.parse(continuedWrite.postDataJSON()).choiceIds).toMatchObject({
        [colorQuestion.id]: ["blue", "other"],
      });
      await expect(card(respondentPage, 2).getByText(DELIVERY_QUESTION)).toBeVisible();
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
        await expect(frame.locator("#questionCard-2").getByText(DELIVERY_QUESTION)).toBeVisible({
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
        await card(secondPage, 2).getByPlaceholder(PLACEHOLDER).fill("On time");
        await card(secondPage, 2).getByRole("button", { name: "Finish" }).click();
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
      select: { data: true, meta: true },
    });
    expect(stored.data).toMatchObject({
      [orderQuestion.id]: "A blue bicycle",
      [colorQuestion.id]: ["Blue", "Blue"],
      [deliveryQuestion.id]: "On time",
    });
    expect(stored.meta.choiceIds).toEqual({ [colorQuestion.id]: ["blue", "other"] });
  });

  test("generate links, revoke one, and its link is refused", async ({ page, users }) => {
    const user = await users.create();
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("The user fixture did not seed a workspace");
    const { id: surveyId } = await seedPublishedSurvey({ workspaceId, userId: user.id, type: "link" });
    await waitForAuthzedOutbox([surveyId]);
    const link = await prisma.distribution.create({
      data: { name: "Partner panel", type: "link", status: "active", surveyId, workspaceId },
      select: { id: true },
    });
    await user.login();

    await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/distributions`);
    await page.getByTestId("distributions-list-table").getByText("Partner panel", { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/distributions/${link.id}$`));
    await expect(page.getByRole("heading", { name: "Invites" })).toBeVisible();

    const links = await test.step("Generate links downloads one link per invite", async () => {
      await page.getByRole("button", { name: "Generate links" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Number of links (1 - 1,000)").fill("3");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        dialog.getByRole("button", { name: "Generate & download links" }).click(),
      ]);
      await expect(page.getByText("3 invite links generated")).toBeVisible();

      const csv = await readFile(await download.path(), "utf8");
      const rows = csv.trim().split(/\r?\n/);
      expect(rows[0]).toBe('"Invite ID","Invite link","Expires at"');
      expect(rows).toHaveLength(4);
      expect(await prisma.surveyInvite.count({ where: { distributionId: link.id } })).toBe(3);
      await expect(page.getByTestId(INVITES_TABLE).getByRole("row")).toHaveCount(4);
      // No cell holds a comma or a quote: an id, a link, and an empty expiry.
      return rows.slice(1).map((row) => row.split(",").map((cell) => cell.replaceAll('"', "")));
    });

    const [inviteId, inviteLink] = links[0];

    await test.step("Revoke marks the invite Revoked", async () => {
      // The table shows only the last 8 characters of each link.
      const row = page
        .getByTestId(INVITES_TABLE)
        .getByRole("row")
        .filter({ hasText: `…${inviteLink.slice(-8)}` });
      await row.getByRole("button", { name: "Open options" }).click();
      await page.getByRole("menuitem", { name: "Revoke" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Revoke this invite?");
      await dialog.getByRole("button", { name: "Revoke" }).click();
      await expect(page.getByText("Invite revoked")).toBeVisible();
      await expect(row).toContainText("Revoked");
      const stored = await prisma.surveyInvite.findUniqueOrThrow({
        where: { id: inviteId },
        select: { revokedAt: true },
      });
      expect(stored.revokedAt).not.toBeNull();
    });

    await test.step("the revoked link no longer opens the survey", async () => {
      await page.goto(inviteLink);
      await expect(page.getByText("This link is no longer available.")).toBeVisible();
    });
  });
});
