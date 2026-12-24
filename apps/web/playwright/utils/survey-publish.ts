import { expect } from "@playwright/test";
import { setTimeout as delay } from "node:timers/promises";
import { Locator, Page } from "playwright";

const PUBLISH_POLL_INTERVAL_MS = 250;

// Scoped to react-hot-toast's own error class (set in modules/ui/components/toaster-client) rather
// than `role="status"`, which the shared `Alert` also uses — several of those are on screen in the
// editor and would be reported as publish failures.
const errorToastsOf = (page: Page): Locator => page.locator(".formbricks__toast__error");

// What stopped a save or publish is counted by a red "N errors found" badge in the editor's menu bar, which stays
// until it is fixed; hovering it lists them. A save that failed for a reason outside the survey says so in a
// "Something went wrong" bar under the menu bar.
export const EDITOR_ERRORS_BADGE_NAME = /^\d+ errors? found$/;
const editorProblemsOf = (page: Page): Locator =>
  page
    .getByRole("button", { name: EDITOR_ERRORS_BADGE_NAME })
    .or(page.getByRole("region", { name: /^Something went wrong/ }));

// What the editor says is wrong. The badge's own text is only the count; the messages are in the list it opens on
// hover, so open that and read it, falling back to the bar's text for a failure outside the survey.
const describeEditorProblems = async (page: Page): Promise<string> => {
  const badge = page.getByRole("button", { name: EDITOR_ERRORS_BADGE_NAME });
  if (await badge.isVisible()) {
    await badge.hover();
    const list = page.getByRole("dialog", { name: EDITOR_ERRORS_BADGE_NAME });
    await list.waitFor({ state: "visible", timeout: 2000 }).catch(() => undefined);
    if (await list.isVisible()) return (await list.innerText()).trim().replaceAll(/\n+/g, " | ");
  }
  return (await editorProblemsOf(page).first().innerText()).trim();
};

// The editor button that activates a survey: "Activate", "Schedule survey" once a publish date is set,
// or the CX editor's "Save & close".
const ACTIVATION_TRIGGERS = {
  activate: "Activate",
  schedule: "Schedule survey",
  saveAndClose: "Save & close",
} as const;

/**
 * Activates (or schedules) the survey open in the editor.
 *
 * Survey visibility is enforced in the E2E run, so a survey a person creates starts restricted and the
 * editor opens Collaborate before it goes active. This answers "Visible to workspace" — the state every
 * spec other than survey-visibility.spec.ts expects, and the one webhooks, integrations and other members need. The
 * dialog is required, not optional: a survey that skips it has not started restricted, which is itself
 * a regression.
 *
 * Returns once the dialog has closed; callers wait for the navigation they expect.
 */
export const activateSurvey = async (
  page: Page,
  { via = "activate" }: { via?: keyof typeof ACTIVATION_TRIGGERS } = {}
) => {
  const trigger = page.getByRole("button", { name: ACTIVATION_TRIGGERS[via], exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.click({ noWaitAfter: true });
  const actionName = via === "schedule" ? "Schedule survey" : "Activate survey";

  // The editor validates before it opens the dialog and shows an errors badge (or, for
  // a few messages, a toast), so wait for whichever comes first and fail with the editor's own message
  // rather than a locator timeout.
  const dialog = page.getByRole("dialog", { name: "Collaborate" });
  const errorToast = errorToastsOf(page).first();
  const problems = editorProblemsOf(page);
  await expect(dialog.or(errorToast).or(problems).first()).toBeVisible();
  if (await problems.isVisible()) {
    throw new Error(`${actionName} was rejected by the editor: ${await describeEditorProblems(page)}`);
  }
  if (await errorToast.isVisible()) {
    throw new Error(`${actionName} was rejected by the editor: ${(await errorToast.innerText()).trim()}`);
  }

  await dialog.getByText("Visible to workspace", { exact: true }).click();
  await expect(dialog.getByRole("radio", { name: "Visible to workspace" })).toBeChecked();
  await dialog.getByRole("button", { name: actionName, exact: true }).click({ noWaitAfter: true });
  // The dialog stays open, loading, while the visibility change is saved; it closes as activation starts.
  await expect(dialog).toBeHidden({ timeout: 30_000 });
};

/**
 * Publish the survey being edited and wait for the summary page.
 *
 * The editor validates client-side and lists what is wrong in its problems box, so a failed publish
 * otherwise surfaces as an opaque `waitForURL` timeout. This watches for the navigation and collects
 * the problems (and any error toast) alongside it, then fails with the message the editor actually
 * gave — or says plainly that none was shown, which points at a slow publish rather than a rejected
 * one.
 */
export const publishSurvey = async (page: Page): Promise<void> => {
  // Matches the per-test timeout in playwright.config.ts, and the `waitForURL` timeout every call
  // site used before this helper existed. Publishing the 13-element survey is the slowest step in
  // the suite; a shorter budget would turn a slow-but-passing run red.
  const publishTimeoutMs = 120000;
  // A link survey lands on its Distributions tab, an app survey on its summary.
  const summaryUrl = /\/workspaces\/[^/]+\/surveys\/[^/]+\/(summary|distributions)(\?.*)?$/;
  const errorToasts = errorToastsOf(page);
  const problems = editorProblemsOf(page);

  await activateSurvey(page);

  const navigated = page
    .waitForURL(summaryUrl, { timeout: publishTimeoutMs })
    .then(() => true)
    .catch(() => false);

  const seen = new Set<string>();

  for (;;) {
    // Racing the navigation keeps the toast reads off a destroyed execution context: once the
    // summary page starts loading, `navigated` wins and no further query is issued.
    // A poll interval, not a wait for the page: the loop ends as soon as `navigated` settles.
    const settled = await Promise.race([navigated, delay(PUBLISH_POLL_INTERVAL_MS).then(() => null)]);

    if (settled === true) return;
    if (settled === false) break;

    // The publish may still navigate between the race above and this read.
    const reportedTexts = [
      ...(await errorToasts.allInnerTexts().catch(() => [])),
      ...(await problems
        .first()
        .isVisible()
        .then((visible) => (visible ? [describeEditorProblems(page)] : []))
        .then((texts) => Promise.all(texts))
        .catch(() => [])),
    ];
    for (const text of reportedTexts) {
      const message = text.trim();
      if (message) seen.add(message);
    }
  }

  const reported =
    seen.size > 0
      ? `Editor reported: ${JSON.stringify([...seen])}`
      : "No problem was shown, so this is a slow publish rather than a rejected one";

  throw new Error(
    `Publish did not reach the summary page within ${publishTimeoutMs}ms. ${reported} (url: ${page.url()})`
  );
};
