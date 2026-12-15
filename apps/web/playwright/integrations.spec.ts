import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";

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
              createdAt: new Date().toISOString(),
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
