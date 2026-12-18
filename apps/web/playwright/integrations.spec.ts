import { expect } from "@playwright/test";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { type IncomingHttpHeaders, createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { DB_TIMEOUT, answer, expectEndingCard, seedOpenTextSurvey } from "./utils/link-survey";
import { SEEDED_ENDING_HEADLINE } from "./utils/seed";

/**
 * Integration settings, driven through Slack: remove a channel mapping, then disconnect. The integration
 * is seeded as an OAuth callback would leave it, with credentials Slack won't accept, so the page's
 * channel lookup fails; neither step needs it. Asserted on what the database holds, so it holds before and
 * after the pages moved from server actions onto `/api/internal/integrations` (ENG-3984). That a mapping
 * change keeps the stored credentials, encrypted at rest (ENG-7311), is covered against a real database in
 * `apps/web/integration/integration-key-race.integration.test.ts` ("keeps the stored key when the client
 * sends redacted credentials") and `apps/web/integration/integration-token-encryption.integration.test.ts`.
 */
test.describe("Integrations", () => {
  test("removes a Slack channel mapping and disconnects Slack", async ({ page, users }) => {
    const user = await users.create();
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");
    const survey = await prisma.survey.findFirstOrThrow({
      where: { workspaceId },
      select: { id: true, name: true },
    });

    const integration = await prisma.integration.create({
      data: {
        type: "slack",
        workspaceId,
        config: {
          key: {
            app_id: "A0E2E",
            authed_user: { id: "U0E2E" },
            token_type: "bot",
            access_token: "xoxb-e2e-not-a-real-token",
            bot_user_id: "B0E2E",
            team: { id: "T0E2E", name: "E2E" },
          },
          data: [
            {
              createdAt: new Date(),
              elementIds: [],
              elements: "All questions",
              surveyId: survey.id,
              surveyName: survey.name,
              channelId: "C0E2E",
              channelName: "e2e-feedback",
            },
          ],
        },
      },
      select: { id: true },
    });
    const stored = () =>
      prisma.integration.findUnique({ where: { id: integration.id }, select: { config: true } });

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/settings/workspace/integrations/slack`, {
      waitUntil: "domcontentloaded",
    });

    await test.step("remove the channel mapping", async () => {
      // The first click on the page: retried, since one that lands before hydration is dropped.
      const deleteMapping = page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true });
      await clickUntilVisible(page.getByRole("button", { name: /e2e-feedback/ }), deleteMapping);
      await deleteMapping.click();

      await expect(page.getByText("Integration removed successfully")).toBeVisible();
      await expect
        .poll(async () => ((await stored())?.config as { data: unknown[] } | undefined)?.data)
        .toEqual([]);
    });

    await test.step("disconnect Slack", async () => {
      await page.getByRole("button", { name: "Delete integration" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete integration", exact: true }).click();

      await expect.poll(stored).toBeNull();
    });
  });

  test("delivers a signed webhook when a respondent finishes a survey", async ({ page, users, baseURL }) => {
    const webhookApp = process.env.PLAYWRIGHT_WEBHOOK_BASE_URL;
    if (!webhookApp && process.env.CI) throw new Error("CI must set PLAYWRIGHT_WEBHOOK_BASE_URL.");
    // A single local dev server rejects loopback by default. Keep the rest of the suite runnable.
    test.skip(
      !webhookApp &&
        (process.env.BULLMQ_WORKER_ENABLED !== "1" ||
          process.env.DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS !== "1"),
      "Set PLAYWRIGHT_WEBHOOK_BASE_URL to a test app with BULLMQ_WORKER_ENABLED=1 and DANGEROUSLY_ALLOW_WEBHOOK_INTERNAL_URLS=1."
    );

    const { workspaceId, surveyId, question } = await seedOpenTextSurvey(users, "What should we improve?");
    const key = randomBytes(32);
    const requests: { headers: IncomingHttpHeaders; body: string }[] = [];
    const receiver = createServer((request, response) => {
      if (request.method !== "POST") return response.writeHead(405).end();
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        requests.push({ headers: request.headers, body });
        response.writeHead(204).end();
      });
    });
    receiver.listen(0, "127.0.0.1");
    await once(receiver, "listening");
    try {
      const { port } = receiver.address() as AddressInfo;
      const webhook = await prisma.webhook.create({
        data: {
          workspaceId,
          url: `http://127.0.0.1:${port}/`,
          triggers: ["responseFinished"],
          surveyIds: [surveyId],
          secret: `whsec_${key.toString("base64")}`,
        },
        select: { id: true },
      });
      const feedback = "Faster reporting";
      await test.step("a respondent submits the survey", async () => {
        await page.goto(new URL(`/s/${surveyId}`, webhookApp ?? baseURL).href);
        await answer(page, question, feedback);
        await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
      });

      await test.step("the receiver verifies the signature and the submitted answer", async () => {
        await expect.poll(() => requests.length, { timeout: DB_TIMEOUT }).toBeGreaterThan(0);
        const { headers, body } = requests[0];
        const id = headers["webhook-id"];
        const timestamp = headers["webhook-timestamp"];
        expect(id).toMatch(/.+/);
        expect(timestamp).toMatch(/^\d+$/);
        // Verify the exact bytes a subscriber receives, independently of the app's signer.
        const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
        expect(headers["webhook-signature"]).toBe(`v1,${signature}`);
        const response = await prisma.response.findFirstOrThrow({
          where: { surveyId },
          select: { id: true },
        });
        expect(JSON.parse(body)).toMatchObject({
          webhookId: webhook.id,
          event: "responseFinished",
          data: { id: response.id, surveyId, finished: true, data: { [question.id]: feedback } },
        });
      });
    } finally {
      receiver.close();
    }
  });

  test("reveals a webhook signing secret only on request, never in the page source", async ({
    page,
    users,
  }) => {
    const user = await users.create();
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");
    const secret = "whsec_e2e_not_a_real_signing_secret";
    await prisma.webhook.create({
      data: {
        name: "E2E webhook",
        url: "https://hooks.example.com/formbricks",
        source: "user",
        triggers: ["responseFinished"],
        surveyIds: [],
        secret,
        workspaceId,
      },
    });

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/settings/workspace/integrations/webhooks`, {
      waitUntil: "domcontentloaded",
    });

    // Only the presence of a secret leaves the server: the list render must not contain the value.
    await expect(page.getByText("E2E webhook")).toBeVisible();
    expect(await page.content()).not.toContain(secret);

    // The first click on the page: retried, since one that lands before hydration is dropped.
    const dialog = page.getByRole("dialog");
    await clickUntilVisible(
      page.getByRole("button", { name: /E2E webhook/ }),
      dialog.getByRole("button", { name: "Settings" })
    );
    await dialog.getByRole("button", { name: "Settings" }).click();

    const secretInput = dialog.getByLabel("Signing secret");
    await expect(secretInput).toHaveValue("••••••••••••••••••••••••");

    await dialog.getByRole("button", { name: "Show" }).click();
    await expect(secretInput).toHaveValue(secret);
  });
});
