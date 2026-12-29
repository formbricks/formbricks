import { createId } from "@paralleldrive/cuid2";
import { type Browser, type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type UsersFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { clickUntilVisible } from "./utils/click-until";
import { advanceButton, createSurveyOwner } from "./utils/link-survey";
import { REVIEW_SURVEY, seedReviewSurvey } from "./utils/preview-links";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import { tableRow } from "./utils/table-toolbar";

/**
 * Preview links (ENG-8495 to ENG-8500): the Preview dialog on both entry points, the page a reviewer without
 * an account opens, and the same page for a signed-in member.
 */

const PAGE_TIMEOUT = 60_000;
const SURVEY_NAME = "Delivery feedback";
const NOT_FOUND = "Survey not found.";

const seedOwnedSurvey = async (
  users: UsersFixture,
  survey: Omit<Parameters<typeof seedReviewSurvey>[0], "workspaceId" | "userId"> = {}
) => {
  const { user, workspaceId } = await createSurveyOwner(users);
  const surveyId = await seedReviewSurvey({ workspaceId, userId: user.id, name: SURVEY_NAME, ...survey });
  return { user, workspaceId, surveyId };
};

/** Turns a survey's preview link on through the API, as the signed-in user, and returns its address. */
const turnOnLink = async (page: Page, surveyId: string): Promise<string> => {
  const response = await page.request.patch(`/api/v3/surveys/${surveyId}/preview-link`, {
    headers: SAME_ORIGIN_HEADERS,
    data: { enabled: true },
  });
  expect(response.status()).toBe(200);
  const { data } = (await response.json()) as { data: { link: string } };
  return data.link;
};

/** A page of someone who isn't signed in. */
const openAsReviewer = async (browser: Browser, url: string): Promise<Page> => {
  const context = await browser.newContext({ locale: "en-US" });
  const reviewer = await context.newPage();
  await reviewer.goto(url);
  return reviewer;
};

const openDialogFromList = async (page: Page, workspaceId: string): Promise<Locator> => {
  await page.goto(`/workspaces/${workspaceId}/surveys`);
  const item = page.getByRole("menuitem", { name: "Preview", exact: true });
  await clickUntilVisible(
    tableRow(page, "survey-list-table", SURVEY_NAME).getByTestId("survey-dropdown-trigger"),
    item
  );
  await item.click();
  const dialog = page.getByRole("dialog", { name: "Preview survey" });
  await expect(dialog).toBeVisible();
  return dialog;
};

const linkSwitch = (dialog: Locator) => dialog.getByRole("switch", { name: /Share a preview link/ });

/** Everything an answered survey would leave behind. */
const countTraces = async (surveyId: string) => ({
  responses: await prisma.response.count({ where: { surveyId } }),
  displays: await prisma.display.count({ where: { surveyId } }),
});

const chooseLanguage = async (page: Page, name: string) => {
  await page.getByRole("button", { name: /^(Language|Sprache|Idioma)/ }).click();
  await page.getByText(name).click();
};

test.describe("survey preview link", () => {
  test("an editor shares a draft, a reviewer goes through it, and a reset kills the old address", async ({
    page,
    browser,
    users,
  }) => {
    const { user, workspaceId, surveyId } = await seedOwnedSurvey(users);
    await user.login();

    const dialog = await openDialogFromList(page, workspaceId);
    await expect(dialog.getByText(`${SURVEY_NAME} · Draft`)).toBeVisible();
    await expect(linkSwitch(dialog)).not.toBeChecked();
    await linkSwitch(dialog).click();
    const address = dialog.getByRole("textbox", { name: "Preview link" });
    await expect(address).toHaveValue(/\/preview\/[^/]+$/);
    const link = await address.inputValue();

    const reviewer = await openAsReviewer(browser, link);
    await expect(reviewer.getByText("Preview · Answers are not saved")).toBeVisible({
      timeout: PAGE_TIMEOUT,
    });
    await expect(reviewer.getByText(REVIEW_SURVEY.arrival.en)).toBeVisible();

    // The answer is required, as on the live survey.
    await advanceButton(reviewer).click();
    await expect(reviewer.getByText(REVIEW_SURVEY.arrival.en)).toBeVisible();
    await expect(reviewer.getByText(REVIEW_SURVEY.rating.en)).toBeHidden();

    // Portuguese is off for respondents; a reviewer still gets it.
    await chooseLanguage(reviewer, "Português");
    await expect(reviewer.getByText(REVIEW_SURVEY.arrival.pt)).toBeVisible();
    await chooseLanguage(reviewer, "English");

    // "On time" jumps over the second question.
    await reviewer.getByText(REVIEW_SURVEY.onTime.en).click();
    await advanceButton(reviewer).click();
    await expect(reviewer.getByText(REVIEW_SURVEY.rating.en)).toBeVisible();
    await expect(reviewer.getByText(REVIEW_SURVEY.reason.en)).toBeHidden();
    await reviewer.getByRole("radio").last().click({ force: true });
    await clickUntilVisible(advanceButton(reviewer), reviewer.getByText(REVIEW_SURVEY.ending.en));

    await reviewer.getByRole("button", { name: "Restart" }).click();
    await expect(reviewer.getByText(REVIEW_SURVEY.arrival.en)).toBeVisible();
    expect(await countTraces(surveyId)).toEqual({ responses: 0, displays: 0 });

    await dialog.getByRole("button", { name: "Reset link" }).click();
    const confirmation = page.getByRole("dialog", { name: "Reset preview link?" });
    await confirmation.getByRole("button", { name: "Reset link" }).click();
    await expect(address).toHaveValue(/\/preview\/[^/]+$/);
    await expect(address).not.toHaveValue(link);
    const newLink = await address.inputValue();

    await reviewer.goto(link);
    await expect(reviewer.getByText(NOT_FOUND)).toBeVisible({ timeout: PAGE_TIMEOUT });
    await reviewer.goto(newLink);
    await expect(reviewer.getByText(REVIEW_SURVEY.arrival.en)).toBeVisible({ timeout: PAGE_TIMEOUT });

    // Off kills the address, on brings the same one back.
    await linkSwitch(dialog).click();
    await expect(address).toBeHidden();
    // Usable again once the change is stored.
    await expect(linkSwitch(dialog)).toBeEnabled();
    await reviewer.reload();
    await expect(reviewer.getByText(NOT_FOUND)).toBeVisible({ timeout: PAGE_TIMEOUT });
    await linkSwitch(dialog).click();
    await expect(address).toHaveValue(newLink);
  });

  test("a preview gets past the PIN, single use and an archived survey, shows what was saved since, and never redirects", async ({
    page,
    browser,
    users,
  }) => {
    const { user, workspaceId, surveyId } = await seedOwnedSurvey(users, {
      data: {
        pin: "4711",
        singleUse: { enabled: true, isEncrypted: true },
        isVerifyEmailEnabled: true,
        endings: [{ id: createId(), type: "redirectToUrl", label: "Shop", url: "https://example.com/shop" }],
      },
    });
    await prisma.workspace.update({
      where: { id: workspaceId },
      data: { customHeadScripts: "<script>window.workspaceTracker = 1;</script>" },
    });
    await user.login();
    const link = await turnOnLink(page, surveyId);
    const reviewer = await openAsReviewer(browser, link);

    // German is on, but its last question isn't translated yet.
    await reviewer.goto(`${link}?lang=de`);
    await reviewer.getByText(REVIEW_SURVEY.onTime.de).click({ timeout: PAGE_TIMEOUT });
    await reviewer.getByRole("button", { name: "Weiter" }).click();
    await expect(reviewer.getByText(REVIEW_SURVEY.rating.en)).toBeVisible();

    const name = "Renamed and archived";
    await prisma.survey.update({
      where: { id: surveyId },
      data: { status: "completed", archivedAt: new Date(), name },
    });
    await reviewer.reload();
    await expect(reviewer.getByText(REVIEW_SURVEY.arrival.de)).toBeVisible({ timeout: PAGE_TIMEOUT });
    await expect(reviewer).toHaveTitle(new RegExp(name));
    const source = await reviewer.content();
    expect(source.includes("4711"), "the PIN is in the page source").toBe(false);
    expect(source.includes("workspaceTracker"), "the workspace's script is in the page source").toBe(false);

    // The ending sends respondents to another site; a reviewer stays and is told so.
    await reviewer.goto(link);
    await reviewer.getByText(REVIEW_SURVEY.onTime.en).click({ timeout: PAGE_TIMEOUT });
    await clickUntilVisible(advanceButton(reviewer), reviewer.getByText(REVIEW_SURVEY.rating.en));
    await advanceButton(reviewer).click();
    await expect(reviewer.getByText("Respondents will not see this card")).toBeVisible();
    await expect(reviewer).toHaveURL(link);
    expect(await countTraces(surveyId)).toEqual({ responses: 0, displays: 0 });
  });

  test("a web/app survey shows in its widget, which Restart brings back", async ({
    page,
    browser,
    users,
  }) => {
    const { user, workspaceId, surveyId } = await seedOwnedSurvey(users, { type: "app", status: "paused" });
    await user.login();
    const dialog = await openDialogFromList(page, workspaceId);
    await linkSwitch(dialog).click();
    const link = await dialog.getByRole("textbox", { name: "Preview link" }).inputValue();

    const reviewer = await openAsReviewer(browser, link);
    const question = reviewer.getByText(REVIEW_SURVEY.arrival.en);
    await expect(question).toBeVisible({ timeout: PAGE_TIMEOUT });
    await expect(reviewer.getByText("Your web app")).toBeVisible();
    // A click on the site closes the widget for good, as it does live.
    await reviewer.locator("#preview-survey-base").click({ position: { x: 20, y: 20 } });
    await expect(question).toBeHidden();
    await reviewer.getByRole("button", { name: "Restart" }).click();
    await expect(question).toBeVisible();

    await reviewer.getByRole("button", { name: "Mobile preview" }).click();
    await expect(reviewer.getByTestId("mobile-preview-container")).toBeVisible();
    await expect(question).toBeVisible();

    await reviewer.getByRole("button", { name: "Close survey" }).click();
    await expect(question).toBeHidden();
    await reviewer.getByRole("button", { name: "Restart" }).click();
    await expect(question).toBeVisible();

    // Finished, the ending card closes itself after three seconds, as on a site.
    await reviewer.getByText(REVIEW_SURVEY.onTime.en).click();
    await clickUntilVisible(advanceButton(reviewer), reviewer.getByText(REVIEW_SURVEY.rating.en));
    const ending = reviewer.getByText(REVIEW_SURVEY.ending.en);
    await advanceButton(reviewer).click();
    await expect(ending).toBeVisible();
    await expect(ending).toBeHidden({ timeout: 10_000 });
    await reviewer.getByRole("button", { name: "Restart" }).click();
    await expect(question).toBeVisible();

    // On a phone the page itself is the site: no frame to switch.
    await reviewer.setViewportSize({ width: 390, height: 844 });
    await expect(reviewer.getByRole("button", { name: "Mobile preview" })).toBeHidden();
    await expect(question).toBeVisible();
    expect(await countTraces(surveyId)).toEqual({ responses: 0, displays: 0 });
  });

  test("a read-only member opens the preview and copies the link, but can't change it", async ({
    page,
    browser,
    context,
    users,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const { user, workspaceId, surveyId } = await seedOwnedSurvey(users);
    await user.login();
    const link = await turnOnLink(page, surveyId);

    // The same person, now a member who may only read the workspace, on a survey nobody owns.
    const { organizationId } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    await prisma.survey.update({ where: { id: surveyId }, data: { ownerId: null } });
    await prisma.membership.update({
      where: { userId_organizationId: { userId: user.id, organizationId } },
      data: { role: "member" },
    });
    const { id: teamId } = await prisma.team.create({
      data: {
        name: "Reviewers",
        organizationId,
        teamUsers: { create: { userId: user.id, role: "contributor" } },
        workspaceTeams: { create: { workspaceId, permission: "read" } },
      },
    });
    await waitForAuthzedOutbox([user.id, organizationId, workspaceId, surveyId, teamId]);

    const dialog = await openDialogFromList(page, workspaceId);
    await expect(linkSwitch(dialog)).toBeChecked();
    await expect(linkSwitch(dialog)).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Reset link" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(page.getByText("Copied to clipboard")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);

    const openPreview = dialog.getByRole("link", { name: "Open internal preview" });
    const [preview] = await Promise.all([context.waitForEvent("page"), openPreview.click()]);
    await expect(preview.getByText(REVIEW_SURVEY.arrival.en)).toBeVisible({ timeout: PAGE_TIMEOUT });

    // The signed-in address opens nothing for someone who isn't signed in.
    const outsider = await openAsReviewer(browser, preview.url());
    await expect(outsider).toHaveURL(/\/auth\/login/, { timeout: PAGE_TIMEOUT });

    // Nor for a member of another organization, who doesn't learn the survey's name either.
    const { user: stranger } = await createSurveyOwner(users);
    await context.clearCookies();
    await stranger.login();
    await preview.reload();
    await expect(preview.getByText(REVIEW_SURVEY.arrival.en)).toBeHidden();
    await expect(preview.getByText("Page not found")).toBeVisible({ timeout: PAGE_TIMEOUT });
    const refusal = await preview.content();
    expect(refusal.includes(SURVEY_NAME), "the refusal names the survey").toBe(false);
  });

  test("the summary's eye opens the same dialog for a closed survey", async ({ page, context, users }) => {
    const { user, workspaceId, surveyId } = await seedOwnedSurvey(users, {
      type: "app",
      status: "completed",
    });
    await user.login();
    await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
    const dialog = page.getByRole("dialog", { name: "Preview survey" });
    await clickUntilVisible(
      page.getByRole("toolbar").getByRole("button", { name: "Preview", exact: true }),
      dialog
    );
    await expect(dialog.getByText(`${SURVEY_NAME} · Closed`)).toBeVisible();

    // The link stays off: the preview opens for the member all the same.
    const openPreview = dialog.getByRole("link", { name: "Open internal preview" });
    const [preview] = await Promise.all([context.waitForEvent("page"), openPreview.click()]);
    await expect(preview.getByText(REVIEW_SURVEY.arrival.en)).toBeVisible({ timeout: PAGE_TIMEOUT });
    expect(await prisma.surveyPreviewLink.count({ where: { surveyId } })).toBe(0);
  });
});
