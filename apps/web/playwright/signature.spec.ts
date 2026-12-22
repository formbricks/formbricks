import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { seedResponse } from "./utils/seed";
import { seedSignaturePng } from "./utils/signature-storage";
import {
  SIGNATURE_URL_PATTERN,
  type SeededSurvey,
  UPLOAD_TIMEOUT,
  attachShot,
  drawWithTouch,
  expectSignaturePng,
  openAsRespondent,
  readSignatureAnswer,
  seedSignatureSurvey,
  signatureCard,
  signaturePad,
  signatureStatus,
  startupFailures,
  submitDrawnSignature,
  trackStorageUploads,
  waitForSignatureAnswer,
} from "./utils/signature-survey";

/**
 * **Signature element, end to end (ENG-6810).**
 *
 * The unit suites pin the pad model, the PNG export, the storage rules for a URL-string answer and the
 * v3 shape on their own. This walks the seams none of them reach, against real object storage: a
 * respondent draws or types in the link survey bundle → Next uploads one PNG through the private
 * storage route → the response holds its relative URL → the owner sees, downloads and exports it → and
 * deleting the response takes the PNG with it.
 *
 * Surveys are seeded through Prisma, and respondents run in their own browser contexts so the owner's
 * session cookie never reaches them. A response the test only needs to exist (a skipped one, or a signed
 * one the owner deletes or keeps) is seeded too: its PNG goes into storage through the same presigned
 * upload the bundle uses (`utils/signature-storage.ts`), so only the journeys about drawing, typing and
 * the exported image itself run a respondent.
 *
 * Storage is real here, not the mock the survey-builder specs install: deleting the response has to
 * make the object disappear, and the private URL has to demand the session. CI runs RustFS for this
 * (see e2e.yml); without S3 configured the whole file skips.
 */

test.describe("Signature element @slow", () => {
  // Without object storage nothing here can run, so the journeys report as skipped on such a machine.
  test.beforeEach(({}, testInfo) => {
    testInfo.skip(
      !process.env.S3_BUCKET_NAME,
      "The Signature journeys need real object storage (S3_BUCKET_NAME)."
    );
  });

  test("a respondent signs by touch and by keyboard, and one PNG is uploaded per signature", async ({
    browser,
    baseURL,
    users,
  }, testInfo) => {
    const owner = await users.create({ skipSurveySeed: true });
    const seeded = await seedSignatureSurvey(owner, { name: "Touch signature", required: true });
    const { context, page } = await openAsRespondent(browser, baseURL, { hasTouch: true });
    const pageErrors = startupFailures(page);
    const uploads = trackStorageUploads(page);

    try {
      const cdp = await context.newCDPSession(page);
      const card = signatureCard(page, seeded.signatureId);
      const pad = signaturePad(card);
      const clear = card.getByRole("button", { name: "Clear" });

      await page.goto(`/s/${seeded.surveyId}`);

      await test.step("a finger stroke signs it, and Clear takes the signature back", async () => {
        await drawWithTouch(cdp, pad);
        await expect(signatureStatus(card)).toHaveText("Signed");
        await attachShot(page, testInfo, "touch-drawn");
        await clear.click();
        await expect(signatureStatus(card)).toHaveText("Not signed");
      });

      await test.step("a second stroke signs again and Next uploads exactly one PNG", async () => {
        await drawWithTouch(cdp, pad);
        await expect(signatureStatus(card)).toHaveText("Signed");
        await page.getByRole("button", { name: "Next", exact: true }).click();
        // Waits on the upload itself: the next card's text can already show in the card stacked behind
        // this one, so seeing it is no proof that Next has run.
        await expect.poll(() => uploads.length, { timeout: UPLOAD_TIMEOUT }).toBe(1);
        await expect(page.getByText("Anything else?")).toBeVisible({ timeout: UPLOAD_TIMEOUT });
      });

      await test.step("the response already holds the relative private URL of the PNG", async () => {
        const answer = await waitForSignatureAnswer(seeded.surveyId, seeded.signatureId);
        expect(answer).toMatch(
          SIGNATURE_URL_PATTERN(seeded.workspaceId, seeded.surveyId, seeded.signatureId)
        );
      });

      await test.step("going back keeps the signature and Next does not upload it again", async () => {
        await page.getByRole("button", { name: "Back" }).click();
        await expect(signatureStatus(card)).toHaveText("Signed");
        await page.getByRole("button", { name: "Next", exact: true }).click();
        await expect(page.getByText("Anything else?")).toBeVisible({ timeout: UPLOAD_TIMEOUT });
        expect(uploads).toHaveLength(1);
      });

      await test.step("a keyboard-only respondent clears it and signs by typing, which replaces the stored PNG", async () => {
        const touchAnswer = await waitForSignatureAnswer(seeded.surveyId, seeded.signatureId);
        await page.getByRole("button", { name: "Back" }).click();
        await clear.click();
        await expect(signatureStatus(card)).toHaveText("Not signed");

        // The Type tab is reached and chosen with the keyboard alone, then Tab lands in the name field.
        const drawTab = card.getByRole("tab", { name: "Draw" });
        await drawTab.focus();
        await page.keyboard.press("ArrowRight");
        const typeTab = card.getByRole("tab", { name: "Type" });
        await expect(typeTab).toBeFocused();
        await page.keyboard.press("Tab");
        const nameInput = card.getByRole("textbox", { name: "Type your name" });
        await expect(nameInput).toBeFocused();
        await page.keyboard.type("Ada Lovelace");
        await expect(signatureStatus(card)).toHaveText("Signed");
        await attachShot(page, testInfo, "typed-name");

        await page.getByRole("button", { name: "Next", exact: true }).focus();
        await page.keyboard.press("Enter");
        await expect.poll(() => uploads.length, { timeout: UPLOAD_TIMEOUT }).toBe(2);
        await expect(page.getByText("Anything else?")).toBeVisible({ timeout: UPLOAD_TIMEOUT });
        // Still two once the card has moved on: a duplicate upload of the typed signature would show here.
        expect(uploads).toHaveLength(2);

        await expect
          .poll(() => readSignatureAnswer(seeded.surveyId, seeded.signatureId), {
            timeout: 30_000,
            message: "the typed signature should replace the drawn one in the response",
          })
          .not.toBe(touchAnswer);
        expect(await readSignatureAnswer(seeded.surveyId, seeded.signatureId)).toMatch(
          SIGNATURE_URL_PATTERN(seeded.workspaceId, seeded.surveyId, seeded.signatureId)
        );
        // And still two once the answer is saved: no upload arrived while the response was stored.
        expect(uploads).toHaveLength(2);
      });

      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("the owner sees, downloads, summarises and exports the signature", async ({
    page,
    browser,
    baseURL,
    users,
  }, testInfo) => {
    const owner = await users.create({ skipSurveySeed: true });
    const seeded = await seedSignatureSurvey(owner, { name: "Owner view", required: false });

    // Two respondents: one signs in the browser, one (seeded) passed over the optional element.
    const answer = await submitDrawnSignature(browser, baseURL, seeded);
    expect(answer).toMatch(SIGNATURE_URL_PATTERN(seeded.workspaceId, seeded.surveyId, seeded.signatureId));

    // The second respondent reached the optional element and left it empty: the "" answer the
    // summary counts as skipped.
    await seedResponse({
      surveyId: seeded.surveyId,
      data: { [seeded.signatureId]: "" },
      extra: { ttc: { [seeded.signatureId]: 1200 } },
    });

    await owner.login();
    const base = `/workspaces/${seeded.workspaceId}/surveys/${seeded.surveyId}`;

    await test.step("the private URL serves the exported PNG to the owner", async () => {
      const png = await page.context().request.get(answer);
      expect(png.status()).toBe(200);
      expect(png.headers()["content-type"]).toContain("image/png");
      await expectSignaturePng(page, await png.body());
    });

    await test.step("the Summary counts signed and skipped and lists the signature", async () => {
      await page.goto(`${base}/summary`);
      // The element's card: the innermost box holding both its heading and its signature list.
      const summary = page
        .locator("div")
        .filter({ has: page.getByRole("heading", { name: seeded.headline, exact: true }) })
        .filter({ has: page.getByTestId("signature-summary-list") })
        .last();
      await expect(summary.getByText("Signed", { exact: true })).toBeVisible();
      await expect(summary.getByText("Skipped", { exact: true })).toBeVisible();
      await expect(summary.getByText("1 response", { exact: true })).toHaveCount(2);

      const thumbnails = summary
        .getByTestId("signature-summary-list")
        .getByRole("listitem")
        .getByRole("button", { name: "Open response details" });
      await expect(thumbnails).toHaveCount(1);
      await attachShot(page, testInfo, "summary");
      await clickUntilVisible(thumbnails, page.getByTestId("signature-response"));
      await page.keyboard.press("Escape");
    });

    await test.step("the responses table shows the signature thumbnail", async () => {
      await page.goto(`${base}/responses`);
      const table = page.getByTestId("response-table").locator("table");
      await expect(table).toBeVisible();
      const thumbnail = table.getByTestId("signature-response-thumbnail");
      await expect(thumbnail).toHaveCount(1);
      const image = thumbnail.getByRole("img", { name: "Signature" });
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBe(900);
      await thumbnail.scrollIntoViewIfNeeded();
      await attachShot(page, testInfo, "table-thumbnail");
    });

    await test.step("the response card shows the image and downloads the same PNG", async () => {
      const card = page.getByTestId("signature-response");
      const signedRow = page
        .getByTestId("response-table")
        .getByRole("row")
        .filter({ has: page.getByTestId("signature-response-thumbnail") });
      await clickUntilVisible(signedRow, card);
      await expect(card.getByRole("img", { name: "Signature" })).toBeVisible();
      await attachShot(page, testInfo, "response-card");

      const download = card.locator('a[download^="signature-"][download$=".png"]');
      await expect(download).toHaveText("Download PNG");
      const downloadPromise = page.waitForEvent("download");
      await download.click();
      const saved = await downloadPromise;
      expect(saved.suggestedFilename()).toMatch(/^signature-.+\.png$/);
      const savedPath = testInfo.outputPath("signature.png");
      await saved.saveAs(savedPath);
      const downloaded = await readFile(savedPath);
      await expectSignaturePng(page, downloaded);
      const served = await page.context().request.get(answer);
      expect(downloaded.equals(await served.body()), "the download is the stored PNG").toBe(true);
      await page.keyboard.press("Escape");
    });

    await test.step("the CSV export carries the absolute URL in the Signature column", async () => {
      // The Export modal's defaults download the Standard CSV.
      await page.getByTestId("fb__custom-filter-export").click();
      await expect(page.getByTestId("export-modal")).toBeVisible();
      const downloadPromise = page.waitForEvent("download");
      await page.getByTestId("export-submit").click();
      const csvDownload = await downloadPromise;
      const csvPath = testInfo.outputPath(csvDownload.suggestedFilename());
      await csvDownload.saveAs(csvPath);
      const csv = await readFile(csvPath, "utf-8");
      const [headerLine] = csv.split("\n");
      expect(headerLine).toContain(seeded.headline);
      expect(csv).toContain(`${baseURL}${answer}`);
    });
  });

  test("deleting a response deletes its PNG and leaves other signatures alone", async ({ page, users }) => {
    const owner = await users.create({ skipSurveySeed: true });
    const doomed = await seedSignatureSurvey(owner, { name: "Delete me", required: false });
    const bystander = await seedSignatureSurvey(owner, { name: "Keep me", required: false });
    // Two signed responses, each with its PNG in storage, are only this test's precondition.
    const seedSigned = async (seeded: SeededSurvey): Promise<string> => {
      const url = await seedSignaturePng(page.request, {
        workspaceId: seeded.workspaceId,
        surveyId: seeded.surveyId,
        elementId: seeded.signatureId,
      });
      expect(url).toMatch(SIGNATURE_URL_PATTERN(seeded.workspaceId, seeded.surveyId, seeded.signatureId));
      await seedResponse({ surveyId: seeded.surveyId, data: { [seeded.signatureId]: url } });
      return url;
    };
    const doomedUrl = await seedSigned(doomed);
    const bystanderUrl = await seedSigned(bystander);

    await owner.login();
    const request = page.context().request;

    await test.step("both PNGs are served to the owner before the delete", async () => {
      for (const url of [doomedUrl, bystanderUrl]) {
        const response = await request.get(url);
        expect(response.status(), url).toBe(200);
        expect(response.headers()["content-type"]).toContain("image/png");
      }
    });

    await test.step("deleting the response in the owner UI removes its PNG", async () => {
      await page.goto(`/workspaces/${doomed.workspaceId}/surveys/${doomed.surveyId}/responses`);
      const thumbnail = page.getByTestId("signature-response-thumbnail");
      await expect(thumbnail).toHaveCount(1);
      const deleteResponse = page.getByRole("button", { name: "Delete response" });
      const signedRow = page.getByRole("row").filter({ has: thumbnail });
      await clickUntilVisible(signedRow, deleteResponse);
      await deleteResponse.click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
      await expect(thumbnail).toHaveCount(0);

      await expect
        .poll(async () => (await request.get(doomedUrl)).status(), {
          timeout: 30_000,
          message: "the URL of a deleted response must stop serving the PNG",
        })
        .toBe(404);
    });

    await test.step("the other survey's signature still loads", async () => {
      const response = await request.get(bystanderUrl);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("image/png");
    });
  });
});
