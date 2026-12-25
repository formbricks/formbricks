import { createId } from "@paralleldrive/cuid2";
import { type Browser, type Locator, type Page, expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  surveyFlowFixture as fixture,
  SURVEY_FLOW_FIXTURE_IDS as ids,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import { surveys } from "@/playwright/utils/mock";
import { type Fixtures, test } from "./lib/fixtures";
import { runChoiceProvenanceJourney } from "./utils/choice-provenance";
import { mockStorageUploads } from "./utils/helper";
import { buildKitchenSinkQuestions, i18nValue } from "./utils/kitchen-sink";
import { SAME_ORIGIN_HEADERS } from "./utils/same-origin";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";
import { localIsoDate, requireWorkspaceId } from "./utils/survey-fixtures";

test("respondent choice identities survive matching labels and ranking moves", async ({ page, users }) => {
  await runChoiceProvenanceJourney(page, users);
});

/**
 * **Survey flow, end to end (ENG-6939).**
 *
 * The unit seams pin each flow rule on its own: the block-flow decision, validation, v3, the Flow
 * outline model, the response routes and the results builders. This walks the one journey none of them
 * reach, across editor, survey bundle and server, on the same fixture survey they all read
 * (`survey-flow-fixture.ts`, "Streaming services 2026"):
 *
 *  1. The fixture is created through `POST /api/v3/surveys`, as an API client would.
 *  2. The Flow tab shows every construct: rules before the first question, block and question show-if,
 *     option show-if, Hidden and copied options, Set value with a formula, Mark as low quality, endings.
 *  3. Two respondents answer the link survey. The first (Netflix and Apple TV+) sees "What would convince
 *     you to try Apple TV+?" appear and disappear live as the answer above it changes. The second
 *     (Netflix, Disney+ and Prime Video) is offered only the options their earlier answers allow, gets a
 *     Set value result stored, and trips "If hours > 112 → Mark as low quality".
 *  4. Results: the response card shows "Not shown", the summary counts "Not shown to 2", and the
 *     response is Low quality.
 *
 * Step 2 is one test and steps 3 and 4 another; each creates its own copy of the fixture through v3.
 *
 * ENG-7437: the "hours > 112" rule also pre-selects "Netflix + Prime Video" in "bundle". The first
 * respondent never matches it and finds nothing pre-selected; the second finds it pre-selected, changes
 * it, and the response stores the changed answer.
 */

const LANGUAGE = "en-US";
const EMBEDDED_FIELDS = fixture.embeddedFields ?? [];

/** The fixture's `{ default: text }` strings as a v3 client writes them: keyed by the default language. */
const toV3Document = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(toV3Document);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0][0] === "default" && typeof entries[0][1] === "string") {
      return { [LANGUAGE]: entries[0][1] };
    }
    return Object.fromEntries(entries.map(([key, entry]) => [key, toV3Document(entry)]));
  }
  return value;
};

/** ENG-7437: the fixture's "hours > 112" rule pre-selects this bundle. */
const PRESELECTED_BUNDLE = "Netflix + Prime Video";

/** The fixture as the body of `POST /api/v3/surveys`: the survey document, live, in a new workspace. */
const toV3CreateBody = (workspaceId: string) => ({
  workspaceId,
  name: fixture.name,
  type: fixture.type,
  status: "inProgress",
  defaultLanguage: LANGUAGE,
  welcomeCard: toV3Document(fixture.welcomeCard),
  startLogic: fixture.startLogic,
  blocks: toV3Document(fixture.blocks),
  endings: toV3Document(fixture.endings),
  hiddenFields: fixture.hiddenFields,
  variables: fixture.variables,
  embeddedFields: EMBEDDED_FIELDS.map(({ field, link }) => ({
    storageKey: link.storageKey,
    key: field.key,
    name: field.name,
    source: field.source,
    dataType: field.dataType,
    defaultValue: field.defaultValue,
    locked: field.locked,
  })),
});

const blockIdx = (blockId: string) => fixture.blocks.findIndex((block) => block.id === blockId);
const block = (blockId: string): TSurveyBlock => fixture.blocks[blockIdx(blockId)];
const headline = (elementId: string): string => {
  const element = fixture.blocks.flatMap((b) => b.elements).find((candidate) => candidate.id === elementId);
  if (!element) throw new Error(`The fixture has no element ${elementId}`);
  return element.headline.default;
};
const endingLabel = (endingId: string): string => {
  const ending = fixture.endings.find((candidate) => candidate.id === endingId);
  if (!ending) throw new Error(`The fixture has no ending ${endingId}`);
  return ending.type === "redirectToUrl" ? (ending.label ?? "") : (ending.headline?.default ?? "");
};

const THANKS = endingLabel(ids.endings.thanks);
const SERVICES = headline("services");
const FAV = headline("fav");
const APPLE_REASON = headline("apple_reason");
const BUNDLE = headline("bundle");
const RECOMMEND = headline("recommend");
const LOW_QUALITY_EMAIL = "jordan.lee@example.com";

/** The renderer's card of one block (`#questionCard--1` is the welcome card). */
const card = (page: Page, blockId: string | "welcome"): Locator =>
  page.locator(`#questionCard-${blockId === "welcome" ? -1 : blockIdx(blockId)}`);

/**
 * Picks an option the way a respondent does: by its label. The native input is visually hidden under
 * the styled control, so it is clicked through the label and then checked for being on.
 */
const choose = async (group: Locator, role: "checkbox" | "radio", name: string) => {
  await group
    .locator("label")
    .filter({ has: group.page().getByRole(role, { name, exact: true }) })
    .click();
  await expect(group.getByRole(role, { name, exact: true })).toBeChecked();
};

const pickServices = async (page: Page, services: string[]) => {
  const servicesGroup = card(page, ids.blocks.services).getByRole("group", { name: SERVICES });
  for (const service of services) {
    await choose(servicesGroup, "checkbox", service);
  }
  await card(page, ids.blocks.services).getByRole("button", { name: "Next" }).click();
};

/** Opens the link survey as a new respondent and passes the welcome card. */
const startSurvey = async (page: Page, surveyId: string, panelId: string) => {
  await page.goto(`/s/${surveyId}?${ids.hiddenFields.panelId}=${panelId}`);
  const welcome = card(page, "welcome");
  await expect(welcome.getByText(fixture.welcomeCard.headline?.default ?? "")).toBeVisible();
  await welcome.getByRole("button", { name: "Next" }).click();
};

/** Submits a page whose questions the respondent leaves unanswered. */
const skipPage = async (page: Page, blockId: string) => {
  const current = card(page, blockId);
  await expect(current.getByText(headline(block(blockId).elements[0].id))).toBeVisible();
  await current.getByRole("button", { name: "Next" }).click();
};

/**
 * Creates the fixture survey through `POST /api/v3/surveys`, as an API client would, for a new owner,
 * and leaves the page signed in as that owner.
 */
const createFixtureSurveyThroughV3 = async (
  page: Page,
  users: Fixtures["users"]
): Promise<{ workspaceId: string; surveyId: string }> => {
  const owner = await users.create({ skipSurveySeed: true });
  if (!owner.workspaceId) throw new Error("users.create() did not return a workspaceId");
  const { workspaceId } = owner;

  const surveyId = await test.step("the fixture survey is created through v3", async () => {
    // The fixture links one field from the workspace library by its key, so the library has it.
    const planTier = EMBEDDED_FIELDS.find((entry) => entry.field.key === "plan_tier")?.field;
    if (!planTier || planTier.source === "reserved") throw new Error("The fixture lost its library field");
    await prisma.embeddedData.create({
      data: {
        workspaceId,
        key: "plan_tier",
        name: planTier.name,
        source: planTier.source,
        dataType: planTier.dataType,
        defaultValue: planTier.defaultValue ?? undefined,
        locked: planTier.locked,
      },
    });

    await owner.login();
    // The page's session writes like the dashboard does, so it carries the browser's same-origin header.
    const response = await page.request.post("/api/v3/surveys", {
      data: toV3CreateBody(workspaceId),
      headers: SAME_ORIGIN_HEADERS,
    });
    const body = (await response.json().catch(() => null)) as { data?: { id?: string } } | null;
    expect(response.status(), JSON.stringify(body)).toBe(201);
    if (typeof body?.data?.id !== "string") throw new TypeError("Survey create response carried no id");
    return body.data.id;
  });

  return { workspaceId, surveyId };
};

test.describe("Survey flow", () => {
  test("the Flow tab outlines every construct of a flow seeded through v3", async ({ page, users }) => {
    const { workspaceId, surveyId } = await createFixtureSurveyThroughV3(page, users);

    await test.step("the Flow tab shows every construct of the fixture", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/edit`);
      // The tabs render on the server. The preview form mounts once the editor can handle clicks.
      await page.getByRole("form", { name: fixture.name, exact: true }).waitFor();
      const flowTab = page.getByRole("button", { name: "Flow", exact: true });
      await flowTab.click();
      await expect(flowTab).toHaveAttribute("aria-current", "page");

      await expect(page.getByText("6 blocks · 4 endings")).toBeVisible();
      // Every block starts collapsed: open them all to see their questions and rules.
      await page.getByRole("button", { name: "Expand", exact: true }).click();

      // Rules before the first question: the screen-out on a missing panel id jumps to its ending.
      await expect(page.getByText("Before the first question", { exact: true })).toBeVisible();
      for (const rule of fixture.startLogic ?? []) {
        await expect(page.locator(`[id="${rule.id}"]`)).toBeVisible();
      }
      const screenOut = page.locator(`[id="${fixture.startLogic?.[0].id}"]`);
      await expect(screenOut).toContainText(endingLabel(ids.endings.notForYou));

      // Every block, by name.
      for (const surveyBlock of fixture.blocks) {
        await expect(page.locator(`[id="flow-${surveyBlock.id}"]`)).toContainText(surveyBlock.name);
      }

      // Block show-if, question show-if, option show-if, a Hidden option and copied options' show-ifs.
      await expect(page.locator(`[id="flow-${ids.blocks.heavyUsers}"]`)).toContainText("Show block if ");
      const question = (blockId: string, elementId: string) =>
        page
          .locator(`[id="flow-${blockId}"]`)
          .getByRole("listitem")
          .filter({ hasText: headline(elementId) });
      // Each question's "Show question if…" and "Show options if…" cells (ENG-6969 T10).
      await expect(
        question(ids.blocks.overall, "apple_reason").getByRole("button", { name: /^Edit show-if: / })
      ).toBeVisible();
      await expect(question(ids.blocks.overall, "fav")).toContainText("1 option");
      await expect(question(ids.blocks.overall, "bundle")).toContainText("1 hidden");
      // Copied options carry the "picked in the source" show-ifs the copy gave them (the copy itself has
      // no badge of its own any more, P70).
      await expect(question(ids.blocks.profile, "recommend")).toContainText("4 options");

      // Set value with a formula, and Mark as low quality.
      // The row draws the field and the questions as chips, without the @ (ENG-6969 T3); its accessible
      // name keeps the expression's text form.
      const scoreRule = page.locator(`[id="${ids.setValue.scoreRule}"]`);
      await expect(scoreRule).toContainText(
        "score = round(ifEmpty(sat_netflix, 0) + ifEmpty(sat_disney, 0) * 2, 1)"
      );
      await expect(scoreRule.locator('[role="button"][aria-expanded]').first()).toHaveAttribute(
        "aria-label",
        /score = round\(ifEmpty\(@sat_netflix, 0\) \+ ifEmpty\(@sat_disney, 0\) \* 2, 1\)/
      );
      await expect(page.locator(`[id="${ids.lowQuality.rule}"]`)).toContainText(
        "Mark response as Low quality"
      );

      // Endings, the redirect one by its label, without an "End:" prefix under "Endings" (ENG-6969 T14).
      for (const ending of fixture.endings) {
        await expect(page.locator(`[id="flow-${ending.id}"]`)).toContainText(endingLabel(ending.id));
      }
    });
  });

  test("respondents run the flow in the link survey and the results report it @slow", async ({
    page,
    users,
  }) => {
    const { workspaceId, surveyId } = await createFixtureSurveyThroughV3(page, users);

    // The last page holds a Cal.com booking question, which loads its embed from cal.com. Nobody books
    // here, so the embed is refused: the journey never waits on, or fails with, outbound network.
    await page.route(
      (url) => url.hostname === "cal.com" || url.hostname.endsWith(".cal.com"),
      (route) => route.abort()
    );

    await test.step("a question appears live on its page as the answer above it changes", async () => {
      // Netflix and Apple TV+: "Heavy users" needs Netflix, Disney+ and Prime Video, so it is skipped.
      await startSurvey(page, surveyId, "panel-1001");
      await pickServices(page, ["Netflix", "Apple TV+"]);
      await skipPage(page, ids.blocks.ratings);
      await skipPage(page, ids.blocks.concept);

      const overall = card(page, ids.blocks.overall);
      const fav = overall.getByRole("radiogroup", { name: FAV });
      const appleReason = overall.getByText(APPLE_REASON);
      await expect(fav).toBeVisible();
      await expect(appleReason).toBeHidden();

      await choose(fav, "radio", "Apple TV+");
      await expect(appleReason).toBeVisible();
      // A Hidden option is never offered, even when its own show-if matches.
      await expect(
        overall.getByRole("radiogroup", { name: BUNDLE }).getByRole("radio", { name: "Netflix + Apple TV+" })
      ).toHaveCount(0);

      await choose(fav, "radio", "Netflix");
      await expect(appleReason).toBeHidden();
      // "Heavy users" was skipped, so its "hours > 112" rule didn't match: nothing is pre-selected.
      await expect(
        overall.getByRole("radiogroup", { name: BUNDLE }).getByRole("radio", { name: PRESELECTED_BUNDLE })
      ).not.toBeChecked();

      await overall.getByRole("button", { name: "Next" }).click();
      // The ending renders once the response write resolves.
      await expect(page.getByText(THANKS)).toBeVisible({ timeout: 15000 });
    });

    await test.step("later questions offer only what earlier answers allow, and Low quality fires", async () => {
      await page.evaluate(() => window.localStorage.clear());
      await startSurvey(page, surveyId, "panel-1002");
      await pickServices(page, ["Netflix", "Disney+", "Prime Video"]);
      await skipPage(page, ids.blocks.ratings);

      // "Heavy users" is shown; 150 hours a week trips "If hours > 112 → Mark as low quality".
      const heavyUsers = card(page, ids.blocks.heavyUsers);
      await expect(heavyUsers.getByText(headline("hours"))).toBeVisible();
      await heavyUsers.getByRole("textbox", { name: headline("hours") }).fill("150");
      await heavyUsers.getByRole("button", { name: "Next" }).click();

      // A 7 keeps the concept rules (score × 2, score ÷ 2) out of the way of the Set value result.
      const concept = card(page, ids.blocks.concept);
      await choose(concept, "radio", "Rate 7 out of 10");
      await concept.getByRole("button", { name: "Next" }).click();

      // Apple TV+ was not picked, so "Which one would you miss the most?" does not offer it.
      const overall = card(page, ids.blocks.overall);
      const fav = overall.getByRole("radiogroup", { name: FAV });
      await expect(fav.getByRole("radio")).toHaveCount(3);
      await expect(fav.getByRole("radio", { name: "Apple TV+" })).toHaveCount(0);
      await expect(overall.getByText(APPLE_REASON)).toBeHidden();
      await choose(fav, "radio", "Netflix");
      // ENG-7437: "hours > 112" pre-selected a bundle; the respondent changes it.
      const bundle = overall.getByRole("radiogroup", { name: BUNDLE });
      await expect(bundle.getByRole("radio", { name: PRESELECTED_BUNDLE })).toBeChecked();
      await choose(bundle, "radio", "Netflix + Disney+");
      await expect(bundle.getByRole("radio", { name: PRESELECTED_BUNDLE })).not.toBeChecked();
      await overall.getByRole("textbox", { name: headline("email") }).fill(LOW_QUALITY_EMAIL);
      await overall.getByRole("button", { name: "Next" }).click();

      // Copied options: only the services picked on the first page, plus the fixed "None of these".
      const profile = card(page, ids.blocks.profile);
      const recommend = profile.getByRole("group", { name: RECOMMEND });
      await expect(recommend).toBeVisible();
      for (const option of ["Netflix", "Disney+", "Prime Video", "None of these"]) {
        await expect(recommend.getByRole("checkbox", { name: option, exact: true })).toBeVisible();
      }
      await expect(recommend.getByRole("checkbox", { name: "Apple TV+" })).toHaveCount(0);
      await profile.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByText(THANKS)).toBeVisible({ timeout: 15000 });

      // The stored response: marked Low quality, with the Set value result
      // score = max(min(abs(150 − 40), 100), 150 ÷ 2) = 100, and its not-shown record.
      await expect
        .poll(
          async () => {
            const responses = await prisma.response.findMany({
              where: { surveyId },
              select: { data: true, outcome: true, variables: true, notShown: true },
            });
            const response = responses.find(
              (candidate) => (candidate.data as Record<string, unknown>).email === LOW_QUALITY_EMAIL
            );
            return (
              response && {
                bundle: (response.data as Record<string, unknown>).bundle,
                outcome: response.outcome,
                score: (response.variables as Record<string, unknown>)[ids.variables.score],
                notShown: response.notShown,
              }
            );
          },
          { timeout: 20000, message: "The low quality response should be stored" }
        )
        .toMatchObject({
          // What the respondent changed the pre-selection to, not the pre-selection.
          bundle: "Netflix + Disney+",
          outcome: "lowQuality",
          score: 100,
          notShown: {
            elements: ["apple_reason"],
            options: { fav: ["apple"], bundle: ["netflix_apple"], recommend: ["apple"] },
          },
        });
    });

    await test.step("the response card shows Not shown and Low quality, the summary counts it", async () => {
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/responses`);
      const notShown = page.getByTestId("response-card-not-shown");
      // A click on the row before the table hydrates opens nothing, so it is retried until the card opens.
      // Only the click is retried: once the card's dialog is open it covers the row, so a retry would
      // click the overlay instead, and the card may need more than a retry's slice to render its body.
      const responseDialog = page.getByRole("dialog");
      await expect(async () => {
        if (!(await responseDialog.isVisible())) {
          await page.getByRole("row").filter({ hasText: LOW_QUALITY_EMAIL }).click();
        }
        await expect(responseDialog).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 30000 });
      await expect(notShown).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId("response-card-not-shown-group")).toContainText(APPLE_REASON);
      // A Low quality response offers to be restored as complete.
      await expect(page.getByRole("button", { name: "Restore as complete" })).toBeVisible();
      await page.keyboard.press("Escape");

      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
      // Both respondents left the Overall page with it hidden, so both count.
      const appleReasonHeader = page.getByTestId("element-summary-header-apple_reason");
      await expect(appleReasonHeader.getByRole("heading", { name: APPLE_REASON, exact: true })).toBeVisible();
      await expect(appleReasonHeader).toContainText("Not shown to 2");
    });
  });
});

// The matrix radio input is visually hidden (sr-only), so it never becomes actionable itself;
// its wrapping <label> is the visible control. Click the label, then assert the radio state.
const checkMatrixRadio = async (page: Page, name: string) => {
  const radio = page.getByRole("radio", { name });
  await radio.locator("..").click();
  await expect(radio).toBeChecked();
};

/**
 * The kitchen-sink survey (one element of every renderable type), plus the types it leaves out that a
 * respondent can still answer — NPS, consent, address and contact info — and an "Other" option on its
 * ranking, which asks for the respondent's own text.
 */
const KITCHEN_SINK_EXTRAS = {
  nps: "How likely are you to recommend us?",
  consent: "Do you accept the terms?",
  consentLabel: "I accept the terms",
  address: "Where do you live?",
  contactInfo: "How can we reach you?",
};

const buildRespondentQuestions = (baseURL: string) => {
  const kitchenSink = buildKitchenSinkQuestions(baseURL) as Record<string, unknown>[];
  const ranking = kitchenSink.find((question) => question.type === "ranking")!;
  ranking.choices = [...(ranking.choices as unknown[]), { id: "other", label: i18nValue("Other") }];
  const field = (placeholder: string, show = true, required = false) => ({
    show,
    required,
    placeholder: i18nValue(placeholder),
  });
  return [
    ...kitchenSink,
    {
      id: createId(),
      type: "nps",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.nps),
      required: true,
      lowerLabel: i18nValue("Not likely"),
      upperLabel: i18nValue("Very likely"),
    },
    {
      id: createId(),
      type: "consent",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.consent),
      label: i18nValue(KITCHEN_SINK_EXTRAS.consentLabel),
      required: true,
    },
    {
      id: createId(),
      type: "address",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.address),
      required: true,
      addressLine1: field("Address Line 1", true, true),
      addressLine2: field("Address Line 2", false),
      city: field("City", true, true),
      state: field("State", false),
      zip: field("Zip", true, true),
      country: field("Country", false),
    },
    {
      id: createId(),
      type: "contactInfo",
      headline: i18nValue(KITCHEN_SINK_EXTRAS.contactInfo),
      required: true,
      firstName: field("First Name", true, true),
      lastName: field("Last Name", false),
      email: field("Email", false),
      phone: field("Phone", false),
      company: field("Company", false),
    },
  ] as Record<string, unknown>[];
};

const KITCHEN_SINK_WELCOME = {
  headline: "Welcome to the kitchen sink",
  description: "Every kind of question.",
};

const TWO_LANGUAGE_SURVEY = {
  english: {
    code: "en-US",
    welcomeHeadline: "Welcome to our survey",
    welcomeDescription: "It takes a minute.",
    headline: "Which plan are you on?",
    subheader: "Pick the one you pay for.",
    options: ["Free", "Pro"],
    firstQuestion: "What is your name?",
    placeholder: "Your name",
    next: "Next",
    back: "Back",
  },
  german: {
    code: "de-DE",
    welcomeHeadline: surveys.germanCreate.welcomeCard.headline,
    welcomeDescription: surveys.germanCreate.welcomeCard.description,
    headline: "Welchen Tarif nutzen Sie?",
    subheader: "Wählen Sie den, für den Sie bezahlen.",
    options: ["Kostenlos", "Profi"],
    firstQuestion: "Wie heißen Sie?",
    placeholder: "Ihr Name",
    next: surveys.germanCreate.next,
    back: surveys.germanCreate.back,
  },
};

/**
 * A survey with a welcome card and two questions, in English (default) and German. The second is the
 * one the spec reads in full: as a later card it has every part, a back button included.
 */
const seedTwoLanguageSurvey = async (workspaceId: string, userId: string) => {
  const { english, german } = TWO_LANGUAGE_SURVEY;
  const both = (key: Exclude<keyof typeof english, "code" | "options">) => ({
    default: english[key],
    [german.code]: german[key],
  });
  const nameBlock: TSurveyBlock = {
    id: createId(),
    name: "Name",
    buttonLabel: both("next"),
    elements: [
      {
        id: createId(),
        type: TSurveyElementTypeEnum.OpenText,
        headline: both("firstQuestion"),
        placeholder: both("placeholder"),
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  };
  const planBlock: TSurveyBlock = {
    id: createId(),
    name: "Plan",
    buttonLabel: both("next"),
    backButtonLabel: both("back"),
    elements: [
      {
        id: createId(),
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: both("headline"),
        subheader: both("subheader"),
        required: true,
        shuffleOption: "none",
        choices: english.options.map((option, index) => ({
          id: createId(),
          label: { default: option, [german.code]: german.options[index] },
        })),
      },
    ],
  };
  const { id: surveyId } = await seedPublishedSurvey({
    workspaceId,
    userId,
    name: "Two languages",
    elements: "none",
    data: {
      blocks: [nameBlock, planBlock],
      endings: [
        { id: createId(), type: "endScreen", headline: { default: "Thanks!", [german.code]: "Danke!" } },
      ],
      welcomeCard: {
        enabled: true,
        headline: both("welcomeHeadline"),
        subheader: both("welcomeDescription"),
        buttonLabel: both("next"),
        timeToFinish: false,
        showResponseCount: false,
      },
    },
  });
  const [defaultLanguage, secondLanguage] = await Promise.all(
    [english.code, german.code].map((code) =>
      prisma.language.upsert({
        where: { workspaceId_code: { workspaceId, code } },
        update: {},
        create: { code, workspaceId },
      })
    )
  );
  await prisma.surveyLanguage.createMany({
    data: [
      { surveyId, languageId: defaultLanguage.id, default: true, enabled: true },
      { surveyId, languageId: secondLanguage.id, default: false, enabled: true },
    ],
  });
  return { surveyId, english, german };
};

/** Opens the survey without ?lang= in a browser that asks for German first. */
const expectWelcomeHeadlineForGermanBrowser = async (
  browser: Browser,
  surveyId: string,
  autoSelectLanguage: boolean,
  headline: string
) => {
  await prisma.survey.update({ where: { id: surveyId }, data: { autoSelectLanguage } });
  // The runner's default `locale` ("en-US") overrides an Accept-Language in extraHTTPHeaders, so
  // clear it for the header to reach the server as written.
  const germanBrowser = await browser.newContext({
    locale: undefined,
    extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9,en;q=0.8" },
  });
  try {
    const respondent = await germanBrowser.newPage();
    await respondent.goto(`/s/${surveyId}`);
    await expect(respondent.locator("#questionCard--1").getByText(headline, { exact: true })).toBeVisible();
  } finally {
    await germanBrowser.close();
  }
};

test.describe("Answering a survey", () => {
  // Uploads on the survey link are answered by this mock, so no test here needs the workspace's real file
  // storage.
  test.beforeEach(async ({ page }) => {
    await mockStorageUploads(page);
  });

  test("stores an answer to every element type and summarizes it", async ({ page, users, baseURL }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = requireWorkspaceId(user);
    const questions = buildRespondentQuestions(baseURL!);
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      name: "Kitchen sink",
      elements: questions as unknown as TLegacyQuestions,
      data: {
        welcomeCard: {
          enabled: true,
          headline: i18nValue(KITCHEN_SINK_WELCOME.headline),
          subheader: i18nValue(KITCHEN_SINK_WELCOME.description),
          timeToFinish: false,
          showResponseCount: false,
        },
      },
    });
    const idOf = (type: string) => questions.find((question) => question.type === type)!.id as string;
    const headlineOf = (type: string) =>
      (questions.find((question) => question.type === type)!.headline as { default: string }).default;
    const pictureChoiceIds = (
      questions.find((question) => question.type === "pictureSelection")!.choices as { id: string }[]
    ).map((choice) => choice.id);
    const formFieldId = (
      questions.find((question) => question.type === "formFields")!.fields as { id: string }[]
    )[0].id;

    let cardIndex = 0;
    /** The card on screen, after checking it is the one expected, and a way to leave it. */
    const nextCard = async (type: string) => {
      const card = page.locator(`#questionCard-${cardIndex++}`);
      await expect(card.getByText(headlineOf(type), { exact: true })).toBeVisible();
      return card;
    };
    const submit = (card: Locator, name = "Next") => card.getByRole("button", { name, exact: true }).click();

    await test.step("answer every card", async () => {
      await page.goto(`/s/${surveyId}`);
      const welcome = page.locator("#questionCard--1");
      await expect(welcome.getByText(KITCHEN_SINK_WELCOME.headline)).toBeVisible();
      await expect(welcome.getByText(KITCHEN_SINK_WELCOME.description)).toBeVisible();
      await submit(welcome);

      let card = await nextCard("openText");
      await card.getByRole("textbox").fill("Open text answer");
      await submit(card);

      card = await nextCard("multipleChoiceSingle");
      await card.locator("label").filter({ hasText: "Pro" }).click();
      await submit(card);

      card = await nextCard("multipleChoiceMulti");
      await card.locator("label").filter({ hasText: "Surveys" }).click();
      await card.locator("label").filter({ hasText: "Integrations" }).click();
      await submit(card);

      card = await nextCard("rating");
      // The label, not the radio: the star's SVG would intercept a click on the input.
      await card.locator('label:has(input[value="4"])').click();
      await submit(card);

      card = await nextCard("ranking");
      for (const choice of ["Support", "Speed"]) await card.getByText(choice, { exact: true }).click();
      // Ranking "Other" opens a required free-text box inside it.
      await card.getByRole("button", { name: "Add Other to ranking" }).click();
      const rankingOther = card.getByRole("textbox", { name: "Other" });
      await submit(card);
      await expect(rankingOther).toHaveAttribute("aria-invalid", "true");
      await rankingOther.fill("Price");
      await submit(card);

      card = await nextCard("matrix");
      await checkMatrixRadio(page, "The product is easy to use Agree");
      await checkMatrixRadio(page, "Support is responsive Neutral");
      await submit(card);

      card = await nextCard("formFields");
      await card.getByLabel("Organization name").fill("Acme");
      // The email is left empty: only the filled field is stored.
      await submit(card);

      card = await nextCard("date");
      await card.getByRole("button", { name: /^Today,/ }).click();
      await submit(card);

      card = await nextCard("fileUpload");
      await card.locator("input[type=file]").setInputFiles({
        name: "file.doc",
        mimeType: "application/msword",
        buffer: Buffer.from("this is test"),
      });
      await expect(card.getByRole("button", { name: "Delete file.doc" })).toBeVisible();
      await submit(card);

      card = await nextCard("pictureSelection");
      // Picture choices are named by position, never by file name (a file name can carry personal data).
      await card.getByRole("img", { name: "Option 2" }).click();
      await submit(card);

      card = await nextCard("cta");
      await submit(card);

      card = await nextCard("nps");
      await card.getByText("8", { exact: true }).click();
      await submit(card);

      card = await nextCard("consent");
      await card.getByLabel(KITCHEN_SINK_EXTRAS.consentLabel).check();
      await submit(card);

      card = await nextCard("address");
      await card.getByLabel("Address Line 1").fill("Main Street 1");
      await card.getByLabel("City").fill("Berlin");
      await card.getByLabel("Zip").fill("10115");
      await submit(card);

      card = await nextCard("contactInfo");
      await card.getByLabel("First Name").fill("Jane");
      await submit(card, "Finish");

      await expect(page.getByText(SEEDED_ENDING_HEADLINE, { exact: true })).toBeVisible();
    });

    await test.step("the response stores every answer", async () => {
      await expect
        .poll(async () => {
          const response = await prisma.response.findFirst({
            where: { surveyId },
            select: { data: true, finished: true },
          });
          return response;
        })
        .toEqual({
          finished: true,
          data: expect.objectContaining({
            [idOf("openText")]: "Open text answer",
            [idOf("multipleChoiceSingle")]: "Pro",
            [idOf("multipleChoiceMulti")]: ["Surveys", "Integrations"],
            [idOf("rating")]: 4,
            [idOf("ranking")]: ["Support", "Speed", "Price"],
            [idOf("matrix")]: { "The product is easy to use": "Agree", "Support is responsive": "Neutral" },
            [idOf("formFields")]: { [formFieldId]: "Acme" },
            [idOf("date")]: localIsoDate(new Date()),
            [idOf("fileUpload")]: [expect.stringContaining("file.doc")],
            [idOf("pictureSelection")]: [pictureChoiceIds[1]],
            [idOf("nps")]: 8,
            [idOf("consent")]: "accepted",
            [idOf("address")]: ["Main Street 1", "", "Berlin", "", "10115", ""],
            [idOf("contactInfo")]: ["Jane", "", "", "", ""],
          }),
        });
    });

    await test.step("the summary counts the response and shows its answers", async () => {
      await user.login();
      await page.goto(`/workspaces/${workspaceId}/surveys/${surveyId}/summary`);
      // `.first()`: the NPS header also heads a second, per-score card.
      const summaryOf = (type: string) =>
        page
          .getByTestId(`element-summary-header-${idOf(type)}`)
          .first()
          .locator("..");
      const answeredTypes = questions
        .map((question) => question.type as string)
        .filter((type) => type !== "cta");
      for (const type of answeredTypes) {
        await expect(summaryOf(type), type).toContainText("1 response");
      }
      await expect(summaryOf("openText")).toContainText("Open text answer");
      await expect(summaryOf("multipleChoiceSingle")).toContainText("Pro");
      await expect(summaryOf("multipleChoiceMulti")).toContainText("Integrations");
      await expect(summaryOf("ranking")).toContainText("Price");
      await expect(summaryOf("formFields")).toContainText("Acme");
      await expect(summaryOf("address")).toContainText("Main Street 1");
      await expect(summaryOf("contactInfo")).toContainText("Jane");
    });
  });

  test("shows every part of a card in the respondent's language", async ({ browser, page, users }) => {
    const user = await users.create({ skipSurveySeed: true });
    const workspaceId = requireWorkspaceId(user);
    const { surveyId, english, german } = await seedTwoLanguageSurvey(workspaceId, user.id);

    await test.step("?lang= opens the German survey", async () => {
      await page.goto(`/s/${surveyId}?lang=${german.code}`);
      const welcome = page.locator("#questionCard--1");
      await expect(welcome.getByText(german.welcomeHeadline)).toBeVisible();
      await expect(welcome.getByText(german.welcomeDescription)).toBeVisible();
      await welcome.getByRole("button", { name: german.next, exact: true }).click();

      const firstCard = page.locator("#questionCard-0");
      await expect(firstCard.getByText(german.firstQuestion, { exact: true })).toBeVisible();
      await firstCard.getByPlaceholder(german.placeholder).fill("Jana");
      await firstCard.getByRole("button", { name: german.next, exact: true }).click();

      const card = page.locator("#questionCard-1");
      await expect(card.getByText(german.headline, { exact: true })).toBeVisible();
      await expect(card.getByText(german.subheader, { exact: true })).toBeVisible();
      for (const option of german.options) {
        await expect(card.locator("label").filter({ hasText: option })).toBeVisible();
      }
      await expect(card.getByRole("button", { name: german.next, exact: true })).toBeVisible();
      await expect(card.getByRole("button", { name: german.back, exact: true })).toBeVisible();
      await expect(card.getByText(english.headline)).toBeHidden();
    });

    await test.step("the browser language picks the survey language when no ?lang= is given", async () => {
      await expectWelcomeHeadlineForGermanBrowser(browser, surveyId, true, german.welcomeHeadline);
      // With the setting off, the same German browser gets the default (English) language.
      await expectWelcomeHeadlineForGermanBrowser(browser, surveyId, false, english.welcomeHeadline);
    });
  });
});
