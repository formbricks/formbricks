import { type Page } from "@playwright/test";
import { waitForSurveyEditor } from "./survey-creation";

/**
 * Opens a survey seeded with `seedPublishedSurvey` in the editor, for a spec whose subject is the editor
 * but whose survey is only a precondition: it starts there instead of creating one from scratch.
 */
export const openSeededSurveyInEditor = async (
  page: Page,
  { workspaceId, surveyId }: { workspaceId: string; surveyId: string }
): Promise<void> => {
  await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/edit`);
  await waitForSurveyEditor(page, surveyId);
};
