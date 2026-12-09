import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { requireLicensedFeature } from "./utils/helper";

// Organization settings › Directories (ENG-7497, ADR 0063): an owner makes one directory for two workspaces
// that have none, and removes one again through the confirm step. Contacts is On here (CI's license); its
// Upsell journey runs on Cloud Free in billing.spec.ts. Which workspaces the picker greys out is
// covered by `display.test.ts`.
test.describe("Contact directories settings", () => {
  test("creates a directory for two workspaces, then removes one of them", async ({ page, users }) => {
    const stamp = Date.now();
    const user = await users.create({ workspaceName: `Alpha ${stamp}`, skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("Workspace not seeded for test");
    const workspaceA = { id: user.workspaceId, name: `Alpha ${stamp}` };

    // The users fixture gives its workspace a directory; these two are made the way a new workspace is,
    // without one.
    const [workspaceB, workspaceC] = await Promise.all(
      [`Bravo ${stamp}`, `Charlie ${stamp}`].map((name) =>
        prisma.workspace.create({
          data: { name, organizationId: user.organizationId },
          select: { id: true, name: true },
        })
      )
    );
    const directoryName = `Northwind ${stamp}`;

    await user.login();
    await page.goto(`/organizations/${user.organizationId}/settings/contact-directories`, {
      waitUntil: "domcontentloaded",
    });

    // The list loads on the client after hydration; Create directory stays disabled until it has.
    const createButton = page.getByRole("button", { name: "Create directory" });
    // Contacts is On with CI's license: the page shows directories, not the Contacts upsell.
    await requireLicensedFeature(page, createButton, "Contacts");
    await expect(createButton).toBeEnabled({ timeout: 30_000 });

    const table = page.getByRole("table", { name: "Contact directories" });
    // The fixture names its directory after the workspace, as the migration does.
    await expect(table.getByRole("row").filter({ hasText: workspaceA.name })).toBeVisible();

    await createButton.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Name").fill(directoryName);
    await dialog.getByPlaceholder("Select workspaces").click();
    await page.getByRole("option", { name: workspaceB.name }).click();
    await page.getByRole("option", { name: workspaceC.name }).click();
    // The open list covers the dialog's buttons; Escape closes only the list.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option", { name: workspaceC.name })).toBeHidden();
    await expect(dialog.getByText("Workspaces in one directory share their contacts.")).toBeVisible();

    await dialog.getByRole("button", { name: "Create directory" }).click();
    await expect(page.getByText("Directory created")).toBeVisible();
    await expect(dialog).toBeHidden();

    // The new directory with both workspaces; Alpha keeps its own.
    const row = table.getByRole("row").filter({ hasText: directoryName });
    await expect(row.getByRole("cell").nth(0)).toHaveText(directoryName);
    await expect(row.getByRole("cell").nth(1)).toHaveText("2");
    await expect(row.getByRole("cell").nth(2)).toHaveText("Email");
    await expect(row.getByRole("cell").nth(3)).toHaveText("0");
    await expect(table.getByRole("row").filter({ hasText: workspaceA.name })).toHaveCount(1);

    // Removing Charlie goes through the confirm step and only unlinks it.
    await row.getByRole("button", { name: "Manage" }).click();
    await dialog.getByRole("button", { name: `Remove ${workspaceC.name}` }).click();
    await dialog.getByRole("button", { name: "Save" }).click();
    const confirm = page.getByRole("dialog", {
      name: `Remove “${directoryName}” directory access from “${workspaceC.name}” workspace?`,
    });
    await expect(confirm).toBeVisible();
    await confirm
      .getByRole("button", { name: `Remove workspace access to “${directoryName}” contact directory` })
      .click();
    await expect(page.getByText("Directory updated")).toBeVisible();
    await expect(row.getByRole("cell").nth(1)).toHaveText("1");

    await page.goto(`/workspaces/${workspaceB.id}/contacts`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(`${directoryName} directory`)).toBeHidden();
    await page.goto(`/workspaces/${workspaceC.id}/contacts`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("No contact directory linked")).toBeVisible();

    // Alpha keeps its directory, so its Contacts page offers the upload and no upsell.
    await page.goto(`/workspaces/${workspaceA.id}/contacts`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: /Upload CSV/ })).toBeEnabled();
    await expect(page.getByText("Formbricks Pro", { exact: true })).toHaveCount(0);
  });
});
