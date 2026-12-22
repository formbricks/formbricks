import { expect } from "@playwright/test";
import { Page } from "playwright";
import { clickUntilVisible } from "./click-until";

const SURVEY_CREATE_API_PATHS = new Set(["/api/v3/surveys", "/api/v3/surveys/templates"]);

export const waitForSurveyCreateResponse = async (page: Page): Promise<string> => {
  const response = await page.waitForResponse((response) => {
    const url = new URL(response.url());

    return SURVEY_CREATE_API_PATHS.has(url.pathname) && response.request().method() === "POST";
  });
  if (response.status() !== 201) {
    throw new Error(`Creating the survey answered ${response.status()}: ${await response.text()}`);
  }

  // The id comes from the header: opening the editor loads a new page, which can drop the body before it
  // is read.
  const surveyId = (await response.headerValue("location"))?.split("/").pop();
  if (!surveyId) {
    throw new TypeError("Survey create response did not include a survey id");
  }

  return surveyId;
};

export const waitForSurveyEditor = async (
  page: Page,
  surveyId: string,
  options: { mode?: "cx" } = {}
): Promise<void> => {
  const editorUrlPattern = new RegExp(String.raw`/workspaces/[^/]+/surveys/${surveyId}/edit(?:\?.*)?$`);
  const currentUrl = new URL(page.url());

  if (!editorUrlPattern.test(`${currentUrl.pathname}${currentUrl.search}`)) {
    await page.waitForURL(editorUrlPattern);
  }
  // The route has a loading skeleton, so the URL changes as soon as the skeleton shows, before the
  // editor's data has loaded. Wait for the skeleton to go, bounded by the test timeout (no action timeout
  // is configured) rather than the 5 s assertion budget below: a cold editor under a full parallel suite
  // can take longer than that.
  await page.getByTestId("survey-editor-loading").waitFor({ state: "detached" });

  if (options.mode === "cx") {
    await expect(page).toHaveURL(
      new RegExp(String.raw`/workspaces/[^/]+/surveys/${surveyId}/edit\?.*mode=cx`)
    );
  }

  // A just-created survey the editor refuses renders the 404 page, which would otherwise surface as
  // a bare "Settings not found" timeout. Name it, so the failure points at authorization, not timing.
  const editorReady = page.getByRole("button", {
    name: options.mode === "cx" ? "Save & close" : "Settings",
    exact: true,
  });
  const notFound = page.getByRole("heading", { name: "Page not found" });
  await expect(editorReady.or(notFound).first()).toBeVisible();
  if (await notFound.isVisible()) {
    throw new Error(`The editor answered 404 for survey ${surveyId}, which was just created by this user`);
  }
};

export const createSurveyFromScratch = async (page: Page, options: { mode?: "cx" } = {}): Promise<string> => {
  const createSurveyButton = page.getByRole("button", { name: "Create survey", exact: true });
  const startFromScratchButton = page.getByText("Start from scratch", { exact: true }).first();
  let surveyId: string;

  if (await createSurveyButton.isVisible().catch(() => false)) {
    [surveyId] = await Promise.all([waitForSurveyCreateResponse(page), createSurveyButton.click()]);
  } else if (await startFromScratchButton.isVisible().catch(() => false)) {
    // Armed before the click because this card may create the survey itself. If the click throws, the
    // rejection when the page closes is handled here, not reported as an unhandled one.
    const createResponse = waitForSurveyCreateResponse(page);
    void createResponse.catch(() => undefined);
    await startFromScratchButton.click();

    const createSurveyButtonAppeared = await Promise.race([
      createSurveyButton
        .waitFor({ state: "visible", timeout: 5000 })
        .then(() => true)
        .catch(() => false),
      createResponse.then(() => false),
    ]);

    if (createSurveyButtonAppeared) {
      await createSurveyButton.click();
    }
    surveyId = await createResponse;
  } else {
    // The survey list paints "New survey" before it hydrates, and a click that lands first opens no menu.
    // Click it until the menu shows, then pick "Start from scratch" once: that is the click that creates.
    const startFromScratchItem = page.getByRole("menuitem", { name: "Start from scratch" });
    await clickUntilVisible(page.getByRole("button", { name: "New survey" }), startFromScratchItem);
    [surveyId] = await Promise.all([waitForSurveyCreateResponse(page), startFromScratchItem.click()]);
  }

  await waitForSurveyEditor(page, surveyId, options);
  await expect(page.getByRole("main").getByText("What would you like to know?").first()).toBeVisible();

  return surveyId;
};

export const useSelectedTemplate = async (page: Page): Promise<string> => {
  const createResponse = waitForSurveyCreateResponse(page);
  await page.getByRole("button", { name: "Use this template", exact: true }).click();
  const surveyId = await createResponse;
  await waitForSurveyEditor(page, surveyId);

  return surveyId;
};
