import { expect } from "@playwright/test";
import { prisma } from "@formbricks/database";
import { test } from "./lib/fixtures";
import { createUserWithApiKey } from "./utils/api-key";
import { waitForAuthzedOutbox } from "./utils/authzed";
import { requireLicensedFeature } from "./utils/helper";
import {
  CARD_TIMEOUT,
  DB_TIMEOUT,
  answer,
  answerBox,
  countResponses,
  createSurveyOwner,
  expectEndingCard,
  openTextQuestion,
  pollStoredResponse,
  postResponseDirectly,
} from "./utils/link-survey";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

/**
 * The gates in front of a public link survey (`/s/<id>`): a PIN, a single-use link, an inactive survey and a
 * response limit. Each one is decided where it is unit-tested: `public-access.ts` (which states serve and
 * which take responses), `single-use-link.ts`, `pin-token.ts`, the v2 client responses route
 * (`utils.test.ts` refuses a response to a survey that is not in progress or lacks its PIN token) and the
 * response pipeline's auto-complete. What only a browser shows is that they are wired together: the server
 * page picks the gate, the published survey bundle renders behind it, and the response it posts is the one
 * stored. So each test seeds its survey, meets the gate as an anonymous respondent, and reads the result
 * back out of the database.
 *
 * Links made before Distributions (ENG-8343) open their survey through its Survey link: the plain link and a
 * single-use link above, and a pretty URL and a personal link (`/c/<token>`), minted through the management
 * API the way they always were. Which link a request opens is decided in `link-entry.integration.test.ts`.
 *
 * The gate screens are also translated chrome, in the language the link asked for: the last test opens the
 * PIN and verify-email screens with `?lang=de` and reads them in German, loaded from the link-survey locale
 * subset rather than the whole web-app locale (ENG-8008).
 *
 * Not covered: getting past the verify-email gate, which needs the emailed link (the mail catcher arrives
 * with ENG-7524); quotas and spam protection, licensed features with their own gates.
 */

/**
 * Strings from `locales/de-DE.json`, ASCII-only so they read the same in a bundled chunk whether or not
 * the bundler escapes non-ASCII characters. The first two are link-survey keys (`s.enter_pin`,
 * `s.verify_email_before_submission`); the last is a dashboard key (`auth.login.login_to_your_account`)
 * that only the whole web-app locale carries, never the link-survey subset.
 */
const GERMAN_ENTER_PIN = "Gib unten die PIN ein";
const GERMAN_VERIFY_EMAIL_HEADING = "Verifiziere deine E-Mail, um zu antworten";
const GERMAN_DASHBOARD_ONLY = "Melde dich bei deinem Konto an";

test.describe("Link survey gates", () => {
  test("a PIN-protected survey refuses a wrong PIN and opens, and takes a response, with the right one", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const question = openTextQuestion("What should we build next?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [question] as unknown as TLegacyQuestions,
      data: { pin: "1234" },
    });

    await page.goto(`/s/${surveyId}`);
    await expect(page.getByText("This survey is protected. Enter the PIN below.")).toBeVisible({
      timeout: CARD_TIMEOUT,
    });
    // The survey is not in the page before the PIN is right: the server hands it over only then.
    await expect(answerBox(page, question)).toHaveCount(0);

    const firstDigit = page.getByRole("textbox", { name: "Digit 1 of 4" });

    await test.step("a wrong PIN is refused, and so is a response posted without one", async () => {
      const verification = page.waitForResponse((response) =>
        response.url().includes("/api/internal/link-survey-pin-verifications")
      );
      await firstDigit.click();
      await page.keyboard.type("9999");
      expect((await verification).status()).toBeGreaterThanOrEqual(400);
      await expect(answerBox(page, question)).toHaveCount(0);

      expect(
        await postResponseDirectly(page.request, { workspaceId, surveyId, data: { [question.id]: "No PIN" } })
      ).toBe(403);

      // The boxes clear and unlock again once the error has shown.
      await expect(firstDigit).toBeEnabled();
      await expect(firstDigit).toHaveValue("");
    });

    await test.step("the right PIN opens the survey, and its response is stored", async () => {
      await firstDigit.click();
      await page.keyboard.type("1234");
      await answer(page, question, "A PIN-protected answer");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);

      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, answer: response.data[question.id] }),
        "The response given behind the PIN was not stored"
      ).toEqual({ finished: true, answer: "A PIN-protected answer" });
    });
  });

  test("a single-use link opens once, then shows the survey as answered", async ({ page, users }) => {
    // Minted through the management API, the way an operator gets them, so the link carries a real
    // signature rather than one this test re-implements.
    const { userId, workspaceId, apiKey } = await createUserWithApiKey(users);
    const question = openTextQuestion("How did the onboarding call go?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId,
      elements: [question] as unknown as TLegacyQuestions,
      data: { singleUse: { enabled: true, isEncrypted: false } },
    });
    await waitForAuthzedOutbox([surveyId]);

    const minted = await page.request.get(`/api/v1/management/surveys/${surveyId}/singleUseIds?limit=1`, {
      headers: { "x-api-key": apiKey },
    });
    expect(minted.status(), await minted.text()).toBe(200);
    const [link] = ((await minted.json()) as { data: string[] }).data;
    const singleUseUrl = new URL(link);
    const suId = singleUseUrl.searchParams.get("suId");
    // Relative to baseURL, so the suite also runs against an app on another host or port.
    const singleUsePath = `${singleUseUrl.pathname}${singleUseUrl.search}`;

    await test.step("without a link, the survey is invitation-only", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByText("This survey can only be taken by invitation.")).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question)).toHaveCount(0);
    });

    await test.step("the first visit of the link takes a response bound to it", async () => {
      await page.goto(singleUsePath);
      await answer(page, question, "It went well");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);

      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, singleUseId: response.singleUseId }),
        "The single-use response was not stored against its link"
      ).toEqual({ finished: true, singleUseId: suId });
    });

    await test.step("the second visit shows the used state and no survey", async () => {
      await page.goto(singleUsePath);
      await expect(page.getByText("The survey has already been answered.")).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question)).toHaveCount(0);
    });
  });

  test("a paused or scheduled survey shows its inactive screen and takes no response until it opens", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const question = openTextQuestion("Would you recommend us?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [question] as unknown as TLegacyQuestions,
      status: "paused",
    });

    await test.step("paused: the paused screen, and a posted response is refused", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByRole("heading", { name: "Survey Paused" })).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question)).toHaveCount(0);
      expect(
        await postResponseDirectly(page.request, { workspaceId, surveyId, data: { [question.id]: "Paused" } })
      ).toBe(403);
    });

    await test.step("scheduled to open in the future: the scheduled screen", async () => {
      // A scheduled survey is a paused one with a publish date (`survey-renderer.tsx`).
      await prisma.survey.update({
        where: { id: surveyId },
        data: { publishOn: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) },
      });
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByRole("heading", { name: "Survey scheduled." })).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(page.getByText("This survey opens soon.")).toBeVisible();
      await expect(answerBox(page, question)).toHaveCount(0);
    });

    await test.step("in progress, the same survey opens: the screens above came from its state", async () => {
      await prisma.survey.update({
        where: { id: surveyId },
        data: { status: "inProgress", publishOn: null },
      });
      await page.goto(`/s/${surveyId}`);
      await expect(answerBox(page, question)).toBeVisible({ timeout: CARD_TIMEOUT });
      // The same direct post that was refused above is taken now, so the 403 came from the paused state.
      expect(
        await postResponseDirectly(page.request, { workspaceId, surveyId, data: { [question.id]: "Open" } })
      ).toBe(200);
    });

    // Only the post made while the survey was open was stored.
    expect(await countResponses(surveyId)).toBe(1);
  });

  test("a survey closes once its response limit is reached", async ({ page, users }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const question = openTextQuestion("What is your role?");
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [question] as unknown as TLegacyQuestions,
      data: { autoComplete: 1 },
    });

    await test.step("the first respondent gets the survey and completes it", async () => {
      await page.goto(`/s/${surveyId}`);
      await answer(page, question, "Product manager");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
    });

    await test.step("the limit closes the survey", async () => {
      // The response pipeline job, run by the app's own BullMQ worker, counts finished responses and
      // closes the survey.
      await expect
        .poll(
          async () =>
            (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { status: true } }))
              .status,
          { timeout: DB_TIMEOUT, message: "The response limit did not close the survey" }
        )
        .toBe("completed");
    });

    await test.step("the next respondent gets the closed screen, and a posted response is refused", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByRole("heading", { name: "Survey closed" })).toBeVisible({
        timeout: CARD_TIMEOUT,
      });
      await expect(answerBox(page, question)).toHaveCount(0);
      expect(
        await postResponseDirectly(page.request, {
          workspaceId,
          surveyId,
          data: { [question.id]: "Too late" },
        })
      ).toBe(403);
      expect(await countResponses(surveyId)).toBe(1);
    });
  });

  test("a pretty URL and a personal link made before Distributions open the survey", async ({
    page,
    users,
  }) => {
    const { user, workspaceId, organizationId, apiKey } = await createUserWithApiKey(users);
    const question = openTextQuestion("What brought you here?");
    const slug = `e2e-${Date.now().toString(36)}`;
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [question] as unknown as TLegacyQuestions,
      data: { slug },
    });
    await waitForAuthzedOutbox([surveyId]);

    await test.step("a pretty URL opens the survey at its own link", async () => {
      await page.goto(`/p/${slug}?lang=default`);
      await expect(page).toHaveURL(new RegExp(`/s/${surveyId}\\?lang=default$`));
      await answer(page, question, "A pretty-URL answer");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
    });

    await test.step("a personal link opens the survey", async () => {
      // Personal links need Contacts, an Enterprise feature.
      await user.login();
      await page.goto(`/organizations/${organizationId}/settings/contact-directories`, {
        waitUntil: "domcontentloaded",
      });
      await requireLicensedFeature(page, page.getByRole("button", { name: "Create directory" }), "Contacts");

      const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
        where: { id: workspaceId },
        select: { contactDirectoryId: true },
      });
      const contact = await prisma.contact.create({
        data: { workspaceId, directoryId: contactDirectoryId },
        select: { id: true },
      });
      const minted = await page.request.get(
        `/api/v2/management/surveys/${surveyId}/contact-links/contacts/${contact.id}`,
        { headers: { "x-api-key": apiKey } }
      );
      expect(minted.status(), await minted.text()).toBe(200);
      const { surveyUrl } = ((await minted.json()) as { data: { surveyUrl: string } }).data;
      const url = new URL(surveyUrl);

      // The pretty-URL answer above is remembered in this browser; the personal link is a new respondent.
      await page.evaluate(() => window.localStorage.clear());
      await page.goto(`${url.pathname}${url.search}`);
      await answer(page, question, "A personal answer");
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
      await expect.poll(() => prisma.response.count({ where: { surveyId, contactId: contact.id } })).toBe(1);
    });
  });

  test("the PIN and verify-email screens follow ?lang= from the link-survey locale subset", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    // A `?lang=` only reaches the gate when the survey has that language (`getGateLocale`).
    const [english, german] = await Promise.all(
      ["en", "de"].map((code) =>
        prisma.language.create({ data: { code, workspaceId }, select: { id: true } })
      )
    );
    const seedGermanSurvey = async (gate: { pin: string } | { isVerifyEmailEnabled: true }) => {
      const question = {
        ...openTextQuestion("What should we build next?"),
        headline: { default: "What should we build next?", de: "Was sollen wir als Nächstes bauen?" },
      };
      const { id } = await seedPublishedSurvey({
        workspaceId,
        userId: user.id,
        elements: [question] as unknown as TLegacyQuestions,
        data: {
          ...gate,
          languages: {
            create: [
              { languageId: english.id, default: true, enabled: true },
              { languageId: german.id, default: false, enabled: true },
            ],
          },
        },
      });
      return id;
    };
    const pinSurveyId = await seedGermanSurvey({ pin: "1234" });
    const verifyEmailSurveyId = await seedGermanSurvey({ isVerifyEmailEnabled: true });

    await test.step("the PIN screen asks in German, from the subset and not the whole locale", async () => {
      // The browser asks for en-US, so the root layout loads English and the gate switches to German at
      // runtime. Every script the page fetches is kept, to tell which German catalogue that switch loaded:
      // the subset holds the gate's strings and none of the dashboard's.
      const scripts: Promise<string>[] = [];
      page.on("response", (response) => {
        if (response.request().resourceType() === "script" && response.ok()) {
          scripts.push(response.text().catch(() => ""));
        }
      });

      await page.goto(`/s/${pinSurveyId}?lang=de`);
      await expect(page.getByText(GERMAN_ENTER_PIN)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(page.getByRole("textbox", { name: "Ziffer 1 von 4" })).toBeVisible();
      await expect(page.getByText("This survey is protected. Enter the PIN below.")).toHaveCount(0);

      const bodies = await Promise.all(scripts);
      // Proves the bodies were read: the German gate strings arrived in a fetched chunk.
      expect(bodies.some((body) => body.includes(GERMAN_ENTER_PIN))).toBe(true);
      expect(
        bodies.some((body) => body.includes(GERMAN_DASHBOARD_ONLY)),
        "The language switch fetched the whole de-DE web-app locale instead of its link-survey subset"
      ).toBe(false);
    });

    await test.step("the verify-email screen asks in German", async () => {
      await page.goto(`/s/${verifyEmailSurveyId}?lang=de`);
      await expect(page.getByText(GERMAN_VERIFY_EMAIL_HEADING)).toBeVisible({ timeout: CARD_TIMEOUT });
      await expect(page.getByRole("button", { name: "Verifizieren" })).toBeVisible();
      await expect(page.getByText("Verify your email to respond")).toHaveCount(0);
    });
  });
});
