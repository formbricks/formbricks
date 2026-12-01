import { Page } from "@playwright/test";

export async function gotoSurveyTemplates(page: Page, workspaceId: string): Promise<void> {
  await page.goto(`/workspaces/${workspaceId}/surveys/templates`, { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/workspaces\/[^/]+\/surveys\/templates/);
  await page.getByRole("heading", { name: /Create a new survey/i }).waitFor({ state: "visible" });
}

/**
 * Opens the workspace's survey list. `user.login()` no longer lands there, so a test that starts from the
 * list (to create a survey in the editor, say) opens it by the seeded workspace id.
 */
export async function gotoSurveyList(page: Page, workspaceId: string | undefined): Promise<string> {
  if (!workspaceId) throw new Error("The test user has no workspace; create it without withoutWorkspace");
  await page.goto(`/workspaces/${workspaceId}/surveys`);
  return workspaceId;
}
