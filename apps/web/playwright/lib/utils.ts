import { Page } from "@playwright/test";

export async function gotoSurveyTemplates(page: Page, workspaceId: string): Promise<void> {
  await page.goto(`/workspaces/${workspaceId}/surveys/templates`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/workspaces\/[^/]+\/surveys\/templates/);
  await page.getByRole("heading", { name: /Create a new survey/i }).waitFor({ state: "visible" });
}

/**
 * Opens the workspace's survey list, the page a test starts from to create a survey in the editor.
 * `user.login()` opens no page, so the test names the seeded workspace.
 */
export async function gotoSurveyList(page: Page, workspaceId: string | undefined): Promise<void> {
  if (!workspaceId) throw new Error("The test user has no workspace: it was created withoutWorkspace");
  await page.goto(`/workspaces/${workspaceId}/surveys`);
}
