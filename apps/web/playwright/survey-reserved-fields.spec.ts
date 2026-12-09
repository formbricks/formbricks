import { createId } from "@paralleldrive/cuid2";
import { type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type UsersFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { i18nValue } from "./utils/kitchen-sink";
import { OPEN_TEXT_PRESET_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

/**
 * Reserved fields in recall and logic (ENG-1840).
 *
 * Reserved fields are auto-captured metadata (`url`, `source`, `action`, `language`, …) that every
 * survey can reference without declaring anything. This spec covers the two things that can only be
 * proven in a browser:
 *
 * 1. **The mid-survey availability gate.** Recall and logic evaluate client-side while the respondent
 *    is answering, so the picker must offer only fields the renderer can actually resolve then.
 *    `country` and `durationSeconds` are derived server-side at ingest; offering them would let an
 *    author build copy or a condition that can never resolve. A unit test can assert the filter
 *    function, but only this can assert what an author actually sees.
 * 2. **End-to-end resolution in the rendered survey.** The renderer reads a prebuilt bundle
 *    (`apps/web/public/js/surveys.umd.cjs`), so a recall token resolving correctly in the editor
 *    proves nothing about the running survey. This drives the real link survey.
 *
 * Only the picker test is about the editor, and it opens a seeded survey there. The resolution tests
 * seed a published link survey whose headline already holds the recall token, in the shape the editor
 * saves it (`#recall:<id>/fallback:<text>#` inside the editor's paragraph markup), and open its link.
 */

const QUESTION_HEADLINE = OPEN_TEXT_PRESET_HEADLINE;

/** Deliberately un-URL-like, so "the fallback rendered" and "a URL leaked" can never be confused. */
const FALLBACK_MARKER = "FALLBACK-HIT";

const editorPanel = (page: Page): Locator => page.getByRole("main");

/** The recall dropdown the `@` trigger opens inside a rich-text editor. */
const recallDropdown = (page: Page): Locator => page.locator("[data-recall-dropdown]");

/**
 * Expands the first question's card if it is collapsed.
 *
 * The editor activates the first element of the first block on mount, so the card is already open
 * on arrival — clicking its headline would COLLAPSE it and take the rich-text editor with it. Open
 * it only when the editor is not already there, the same idempotent shape `createSurveyFromScratch`
 * and the embedded-fields spec use. The heading is matched by role because the headline text also
 * appears inside the editor's own content, which is what made a plain text match ambiguous.
 */
const openQuestionCard = async (page: Page): Promise<void> => {
  const questionLabel = editorPanel(page).locator('label:has-text("Question*")');

  await clickUntilVisible(editorPanel(page).getByRole("heading", { name: QUESTION_HEADLINE }), questionLabel);
};

/**
 * Types `@` into a rich-text editor to open the recall picker. The editor commits the trigger
 * character before the dropdown mounts, so the dropdown is awaited rather than assumed.
 *
 * The caret is moved to the end first: a click lands it wherever the pointer happened to fall, which
 * on non-empty content splices the recall token into the middle of a word.
 */
const openRecallPicker = async (page: Page, labelText: string): Promise<void> => {
  const label = editorPanel(page).locator(`label:has-text("${labelText}")`);
  const container = label.locator("..").locator("..");
  const editable = container.locator('[contenteditable="true"]').first();

  await editable.click();
  await editable.press("End");
  await editable.pressSequentially("@");
  await expect(recallDropdown(page)).toBeVisible({ timeout: 15000 });
};

type TUser = Awaited<ReturnType<UsersFixture["create"]>>;

const requireWorkspaceId = (user: TUser): string => {
  if (!user.workspaceId) throw new Error("users.create() did not return a workspaceId");
  return user.workspaceId;
};

/** What the editor saves for a headline: its paragraph markup around the typed text. */
const editorHeadline = (text: string): string =>
  `<p class="fb-editor-paragraph" dir="ltr"><span style="white-space: pre-wrap;">${text}</span></p>`;

/**
 * Seeds a published link survey whose one question's headline is `text` followed by a recall of the
 * reserved `url` field with `fallback`. The fallback is not optional housekeeping: the editor refuses to
 * publish a recall token with an empty one ("Fallback missing"), and it is the expected output of the
 * declared-field test below. Returns the survey id.
 */
const seedSurveyRecallingUrl = async (user: TUser, text: string, fallback: string): Promise<string> => {
  const questions = [
    {
      id: createId(),
      type: "openText",
      headline: i18nValue(editorHeadline(`${text}#recall:url/fallback:${fallback}#`)),
      required: false,
      inputType: "text",
      charLimit: { enabled: false },
    },
  ] as unknown as TLegacyQuestions;
  const { id } = await seedPublishedSurvey({
    workspaceId: requireWorkspaceId(user),
    userId: user.id,
    elements: questions,
  });
  return id;
};

test.describe("Reserved fields in recall and logic", () => {
  test("the recall picker offers client-available reserved fields and hides server-derived ones", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId: requireWorkspaceId(user),
      userId: user.id,
      status: "draft",
    });
    await user.login();
    await openSeededSurveyInEditor(page, { workspaceId: requireWorkspaceId(user), surveyId });

    await openQuestionCard(page);
    await openRecallPicker(page, "Question*");

    const dropdown = recallDropdown(page);

    await test.step("client-available reserved fields are offered", async () => {
      // Labels come from `getReservedFieldLabel` (ENG-1853), which resolves each catalog name through
      // a translation key and so spells the acronyms properly — `URL`, not the `Url` that
      // `formatFieldNameToTitleCase` produced from the entry name. Asserting the exact rendered label
      // is what keeps the absence assertions below load-bearing.
      await expect(dropdown.getByText("URL", { exact: true })).toBeVisible();
      await expect(dropdown.getByText("Source", { exact: true })).toBeVisible();
      await expect(dropdown.getByText("Language", { exact: true })).toBeVisible();
    });

    await test.step("server-derived reserved fields are absent", async () => {
      // The acceptance criterion this ticket exists to enforce. NOTE: the ticket description lists
      // browser/os/deviceType as available mid-survey — they are not. All three are parsed from the
      // `user-agent` request header by UAParser in the ingest routes, so the renderer cannot know
      // them; the catalog marks them `server` and the picker filters on that.
      // These are the labels the picker would actually render for these entries — searching for a
      // spelling it never produces would pass no matter what the availability filter did.
      for (const serverOnly of ["Country", "Duration (seconds)", "IP Address", "Browser", "OS", "Finished"]) {
        await expect(dropdown.getByText(serverOnly, { exact: true })).toHaveCount(0);
      }
    });
  });

  test("a link survey headline recalling the url renders the real URL mid-survey", async ({
    page,
    users,
    baseURL,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    const surveyId = await seedSurveyRecallingUrl(user, "You came from ", "somewhere");
    const surveyUrl = new URL(`/s/${surveyId}`, baseURL).toString();

    await test.step("the running survey resolves the token to its own URL", async () => {
      await page.goto(surveyUrl);

      // `url` is the page the survey runs on, so the headline must echo the link just opened —
      // and must not still contain the raw storage token or fall through to its fallback text.
      // The resolved value renders as a text node beside the typed copy, so the assertions sit on
      // the paragraph holding the whole headline rather than on the inner element a text matcher
      // would return, which carries only the typed half.
      const headline = editorPanel(page).locator("p").filter({ hasText: "You came from" }).first();
      await expect(headline).toBeVisible({ timeout: 30000 });
      await expect(headline).toContainText(surveyUrl.split("?")[0]);
      await expect(headline).not.toContainText("#recall:");
    });
  });

  test("a survey DECLARING `url` renders the author's fallback when the field is empty", async ({
    page,
    users,
  }) => {
    // ENG-2538, bug 1 — the one this whole spec exists to keep fixed, and the only place it is
    // provable. `mergeReservedValues` is a spread, and a spread only wins for keys that EXIST: an
    // optional hidden field the respondent never filled overwrote nothing, so the reserved page URL
    // survived into the headline. On a seeded fixture this rendered
    // `url=http://localhost:3000/workspaces/<ws>/surveys/<id>/edit` where the author had written a
    // fallback.
    //
    // Not a preview artefact: a respondent opening `/s/<id>` without the param takes the same path.
    // Supplying the param is what makes it look correct, which is why the happy-path test above
    // misses it — and why this test opens the link BOTH ways.
    const user = await users.create({ skipSurveySeed: true });
    const id = await seedSurveyRecallingUrl(user, "url=", FALLBACK_MARKER);
    const surveyUrl = `/s/${id}`;

    await test.step("declare a hidden field named `url`", async () => {
      const survey = await prisma.survey.findUniqueOrThrow({
        where: { id },
        select: { workspaceId: true },
      });

      // Written directly rather than through the editor because ENG-1839's guard refuses to CREATE a
      // declared field named `url` — which is the point: the 195 surveys in production that already
      // declare it are grandfathered, and they are exactly who this bug hurt. The rows are what the
      // renderer reads (`getSurveyEmbeddedFields`), inlined onto the survey at load.
      const field = await prisma.embeddedData.create({
        data: {
          name: "url",
          source: "ingested",
          dataType: "string",
          workspaceId: survey.workspaceId,
          surveyId: id,
        },
      });
      await prisma.surveyEmbeddedData.create({
        data: {
          storageKey: "url",
          order: 0,
          surveyId: id,
          workspaceId: survey.workspaceId,
          embeddedDataId: field.id,
        },
      });
    });

    await test.step("WITHOUT the param, the headline shows the fallback and never a URL", async () => {
      await page.goto(surveyUrl);

      const headline = editorPanel(page).locator("p").filter({ hasText: "url=" }).first();
      await expect(headline).toBeVisible({ timeout: 30000 });
      await expect(headline).toContainText(`url=${FALLBACK_MARKER}`);
      // The regression itself, asserted on the shape of the leaked value rather than on one URL:
      // the reserved read is the page's own address, so any scheme reaching this headline is the bug.
      await expect(headline).not.toContainText("http");
      await expect(headline).not.toContainText("#recall:");
    });

    await test.step("WITH the param, the respondent's value wins — the grandfather rule", async () => {
      await page.goto(`${surveyUrl}?url=SUPPLIED-BY-RESPONDENT`);

      const headline = editorPanel(page).locator("p").filter({ hasText: "url=" }).first();
      await expect(headline).toBeVisible({ timeout: 30000 });
      await expect(headline).toContainText("url=SUPPLIED-BY-RESPONDENT");
      await expect(headline).not.toContainText(FALLBACK_MARKER);
    });
  });
});
