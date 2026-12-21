import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { seedPublishedSurvey } from "./utils/seed";

/**
 * A Link's invites (ENG-8350, ADR 0092): Generate links makes the invites and downloads their links, a
 * revoked invite shows as Revoked, and its link no longer opens the survey. Which actions a row offers is
 * unit-tested in `invite-row-menu.test.ts`.
 */

const TABLE = "invites-list-table";

test.describe("Distribution invites", () => {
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
      await expect(page.getByTestId(TABLE).getByRole("row")).toHaveCount(4);
      // No cell holds a comma or a quote: an id, a link, and an empty expiry.
      return rows.slice(1).map((row) => row.split(",").map((cell) => cell.replaceAll('"', "")));
    });

    const [inviteId, inviteLink] = links[0];

    await test.step("Revoke marks the invite Revoked", async () => {
      const row = page
        .getByTestId(TABLE)
        .getByRole("row")
        .filter({ hasText: inviteLink.slice(inviteLink.lastIndexOf("/")) });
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
