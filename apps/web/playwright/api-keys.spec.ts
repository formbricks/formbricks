import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { ROLES_API_URL } from "./api/constants";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";

/**
 * The API keys settings page end to end: mint a key, use it, rename it, revoke it. Each phase starts from the
 * previous one's result, so it is one journey with `test.step` phases rather than four tests that would each
 * re-seed an organization and log in.
 *
 * Asserted at feature level — what the page shows, what the database holds, and whether the key opens the
 * API — never how the page talks to the server, so the same spec holds before and after the page moved from
 * server actions onto `/api/internal/api-keys` (ENG-3984).
 */

const stamp = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

test.describe("Organization API keys settings", () => {
  test("mints a working key, renames it and revokes it", async ({ page, users }) => {
    const run = stamp();
    const workspaceName = `API Keys Workspace ${run}`;
    const user = await users.create({
      email: `api-keys-${run}@example.com`,
      name: `api-keys-${run}`,
      workspaceName,
    });
    const { workspaceId } = user;
    if (!workspaceId) throw new Error("Workspace not seeded for the test user");

    await user.login();
    await page.goto(`/workspaces/${workspaceId}/settings/organization/api-keys`, {
      waitUntil: "domcontentloaded",
    });

    const label = `E2E key ${run}`;
    const renamed = `Renamed ${run}`;
    const rowNamed = (name: string) => page.getByTestId("api-key-row").filter({ hasText: name });
    let apiKey = "";
    let apiKeyId = "";

    await test.step("mint a key with read access to the workspace", async () => {
      // The first click on the page: retried, since one that lands before hydration is dropped.
      const labelInput = page.getByPlaceholder("e.g. GitHub, PostHog, Slack");
      await clickUntilVisible(page.getByRole("button", { name: "Create API key" }), labelInput);
      await labelInput.fill(label);
      const addPermission = page.getByTestId("add_permission__button__test");
      const removePermission = page.getByRole("button", {
        name: `Remove permission for ${workspaceName}`,
        exact: true,
      });
      await addPermission.click();
      await addPermission.click();
      await expect(removePermission).toHaveCount(2);
      await removePermission.last().click();
      await expect(removePermission).toHaveCount(1);
      await page.locator("#workspace-permission-select-0").click();
      await page.getByRole("option", { name: "Read", exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Create API key" }).click();

      // The plaintext is shown once, in the new row, and nowhere else.
      const plaintext = rowNamed(label).getByText(/^fbk_/);
      await expect(plaintext).toBeVisible({ timeout: 15000 });
      apiKey = (await plaintext.textContent())?.trim() ?? "";
      expect(apiKey).toMatch(/^fbk_[\w-]+$/);

      const stored = await prisma.apiKey.findFirstOrThrow({
        where: { label },
        include: { apiKeyWorkspaces: true },
      });
      apiKeyId = stored.id;
      expect(stored.apiKeyWorkspaces).toEqual([expect.objectContaining({ workspaceId, permission: "read" })]);
    });

    await test.step("the minted key opens the public API for its workspace and its organization", async () => {
      const response = await page.request.get(`/api/v3/surveys?workspaceId=${workspaceId}`, {
        headers: { "x-api-key": apiKey },
      });
      expect(response.status()).toBe(200);

      // The roles endpoint is organization-level: any valid key reads it, whatever its workspace access.
      const roles = await page.request.get(ROLES_API_URL, { headers: { "x-api-key": apiKey } });
      expect(roles.status()).toBe(200);
      expect((await roles.json()).data).toEqual(expect.arrayContaining([expect.any(String)]));
    });

    await test.step("a reload shows the key without its secret", async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(rowNamed(label)).toBeVisible({ timeout: 15000 });
      await expect(rowNamed(label)).not.toContainText("fbk_");
    });

    await test.step("rename the key", async () => {
      const field = page.getByTestId("api-key-label");
      await clickUntilVisible(rowNamed(label), field);
      await field.fill(renamed);
      await page.getByRole("button", { name: "Save", exact: true }).click();

      await expect(rowNamed(renamed)).toBeVisible({ timeout: 15000 });
      await expect
        .poll(async () => (await prisma.apiKey.findUnique({ where: { id: apiKeyId } }))?.label)
        .toBe(renamed);
    });

    await test.step("revoke the key: it leaves the table, the database and the API", async () => {
      await rowNamed(renamed).getByRole("button", { name: "Delete" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete API key" }).click();

      await expect(rowNamed(renamed)).toHaveCount(0, { timeout: 15000 });
      await expect.poll(() => prisma.apiKey.findUnique({ where: { id: apiKeyId } })).toBeNull();

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByText("You do not have any API keys yet")).toBeVisible({ timeout: 15000 });

      const response = await page.request.get(`/api/v3/surveys?workspaceId=${workspaceId}`, {
        headers: { "x-api-key": apiKey },
      });
      expect(response.status()).toBe(401);
    });
  });
});
