import { createId } from "@paralleldrive/cuid2";
import { type Locator, type Page, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PHOTO_MAX_LONG_EDGE } from "@formbricks/types/storage";
import { test } from "./lib/fixtures";
import { type CapturedStorageUpload } from "./utils/file-uploads";
import * as helper from "./utils/helper";
import { i18nValue } from "./utils/kitchen-sink";
import {
  CARD_TIMEOUT,
  advanceButton,
  createSurveyOwner,
  expectEndingCard,
  pollStoredResponse,
} from "./utils/link-survey";
import {
  type SdkHostPage,
  collectCspViolations,
  configuredAppUrl,
  serveSdkHostPage,
} from "./utils/sdk-host-page";
import { SEEDED_ENDING_HEADLINE, type TLegacyQuestions, seedPublishedSurvey } from "./utils/seed";

// Photo optimization on File Upload questions (ENG-6863): with "Optimize photos" on, the survey bundle
// shrinks a photo in a Blob worker before it uploads. The rules are unit-tested with the worker faked
// (`packages/surveys/src/lib/photo-optimization`); only a real browser decodes, resizes and encodes, and
// only a real CSP blocks the worker, so these tests check the bytes that reach the mock storage. The
// fixture is a synthetic 3000x2000 JPEG with Exif and GPS made for this test (ENG-8303), not a real photo.
const PHOTO_NAME = "photo-optimization-3000x2000-gps.jpg";
const PHOTO = readFileSync(path.resolve(__dirname, "fixtures", PHOTO_NAME));
const PHOTO_HEADLINE = "Upload a photo of the receipt";

const photoUploadQuestion = () => ({
  id: createId(),
  type: "fileUpload",
  headline: i18nValue(PHOTO_HEADLINE),
  required: true,
  allowMultipleFiles: false,
  optimizePhotos: true,
});

/**
 * Walks a JPEG's markers up to the start of the image data: the frame size from the SOF segment, and how
 * many APP1 segments (Exif, which holds GPS, and XMP) it carries.
 */
const readJpeg = (bytes: Buffer): { width: number; height: number; app1Segments: number } => {
  if (bytes.readUInt16BE(0) !== 0xffd8) throw new Error("not a JPEG");
  let offset = 2;
  let app1Segments = 0;
  let size: { width: number; height: number } | null = null;
  while (offset + 4 <= bytes.length) {
    const marker = bytes.readUInt16BE(offset);
    if (marker === 0xffda) break; // Start of scan: no more headers.
    const length = bytes.readUInt16BE(offset + 2);
    if (marker === 0xffe1) app1Segments++;
    // SOF0 to SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      size = { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  if (!size) throw new Error("no frame header");
  return { ...size, app1Segments };
};

// The uploaded-file row (with its Delete button) only renders once the upload has answered, so it is the
// wait for the upload, and by then the mock storage has captured it.
const expectPhotoUploaded = (scope: Page | Locator) =>
  expect(scope.getByRole("button", { name: `Delete ${PHOTO_NAME}` })).toBeVisible({ timeout: CARD_TIMEOUT });

const pickPhoto = (page: Page) =>
  page
    .locator('input[type="file"]')
    .setInputFiles({ name: PHOTO_NAME, mimeType: "image/jpeg", buffer: PHOTO });

test.describe("Photo optimization on File Upload questions", () => {
  test("a large photo uploads smaller, at the long-edge limit, without Exif or GPS", async ({
    page,
    users,
  }) => {
    const { user, workspaceId } = await createSurveyOwner(users);
    const question = photoUploadQuestion();
    const { id: surveyId } = await seedPublishedSurvey({
      workspaceId,
      userId: user.id,
      elements: [question] as unknown as TLegacyQuestions,
    });
    const uploads: CapturedStorageUpload[] = [];
    await helper.mockStorageUploads(page, { onUpload: (upload) => uploads.push(upload) });

    await test.step("pick the photo on the link survey and finish it", async () => {
      await page.goto(`/s/${surveyId}`);
      await expect(page.getByText(PHOTO_HEADLINE)).toBeVisible({ timeout: CARD_TIMEOUT });
      await pickPhoto(page);
      await expectPhotoUploaded(page);
      expect(uploads).toHaveLength(1);
      await advanceButton(page, "Finish").click();
      await expectEndingCard(page, SEEDED_ENDING_HEADLINE);
    });

    await test.step("the uploaded bytes are the optimized photo", async () => {
      // Guards the fixture: a photo already small or without Exif would make the checks below pass anyway.
      expect(readJpeg(PHOTO)).toEqual({ width: 3000, height: 2000, app1Segments: 1 });

      expect(uploads[0].bytes.length).toBeLessThan(PHOTO.length);
      expect(readJpeg(uploads[0].bytes)).toEqual({
        width: PHOTO_MAX_LONG_EDGE,
        height: 1707,
        app1Segments: 0,
      });
      // A JPEG keeps its own name; only HEIC and WebP are renamed to `.jpg`.
      expect(uploads[0].fileName).toBe(PHOTO_NAME);
      expect(uploads[0].fileType).toBe("image/jpeg");
    });

    await test.step("the response stores the uploaded file", async () => {
      await pollStoredResponse(
        surveyId,
        (response) => ({ finished: response.finished, answer: response.data[question.id] }),
        "the finished response with the uploaded file was not stored"
      ).toEqual({
        finished: true,
        answer: [expect.stringMatching(new RegExp(`/${encodeURIComponent(PHOTO_NAME)}$`))],
      });
    });
  });

  test.describe("on a host page whose CSP blocks workers", () => {
    let hostPage: SdkHostPage;
    let workspaceId = "";

    test.beforeAll(async () => {
      // The default host CSP has no `worker-src`, and its `script-src` does not allow `blob:`.
      hostPage = await serveSdkHostPage({
        appUrl: configuredAppUrl(),
        getWorkspaceId: () => workspaceId,
        scriptPath: "/js/sdk/web.umd.cjs",
      });
    });

    test.afterAll(async () => {
      await hostPage.close();
    });

    test("the original photo uploads and the survey finishes", async ({ page, users }) => {
      const owner = await createSurveyOwner(users);
      workspaceId = owner.workspaceId;
      const question = photoUploadQuestion();
      const { id: surveyId, actionKey } = await seedPublishedSurvey({
        workspaceId,
        userId: owner.user.id,
        type: "app",
        elements: [question] as unknown as TLegacyQuestions,
      });
      if (!actionKey) throw new Error("seedPublishedSurvey did not return an action key");

      const uploads: CapturedStorageUpload[] = [];
      await helper.mockStorageUploads(page, { onUpload: (upload) => uploads.push(upload) });
      await collectCspViolations(page);
      const widget = page.locator("#formbricks-modal-container");

      await test.step("open the app survey on the host page and pick the photo", async () => {
        await page.goto(hostPage.url);
        await page.waitForFunction(() => Boolean((window as unknown as { formbricks?: unknown }).formbricks));
        await page.evaluate(
          (key) =>
            (
              window as unknown as { formbricks: { track: (code: string) => Promise<void> } }
            ).formbricks.track(key),
          actionKey
        );
        await expect(widget.getByText(PHOTO_HEADLINE)).toBeVisible({ timeout: CARD_TIMEOUT });

        await pickPhoto(page);
        await expectPhotoUploaded(widget);
      });

      await test.step("the original bytes upload, after the policy blocked the worker", async () => {
        expect(uploads).toHaveLength(1);
        expect(uploads[0].fileName).toBe(PHOTO_NAME);
        expect(uploads[0].bytes.equals(PHOTO)).toBe(true);

        // Proves the optimizer did try: without the attempt there is no violation, and the bytes above would
        // match for the wrong reason. The worker is the only thing this page's policy blocks.
        const directives = await page.evaluate(() =>
          (
            window as unknown as { __cspViolations: { directive: string; blockedURI: string }[] }
          ).__cspViolations.map(({ directive, blockedURI }) => `${directive} ${blockedURI}`)
        );
        expect(directives.length).toBeGreaterThan(0);
        expect(new Set(directives)).toEqual(new Set(["worker-src blob"]));
      });

      await test.step("the survey finishes and stores the original photo", async () => {
        await widget.getByRole("button", { name: "Finish" }).click();
        await pollStoredResponse(
          surveyId,
          (response) => ({ finished: response.finished, answer: response.data[question.id] }),
          "the finished response with the original photo was not stored"
        ).toEqual({
          finished: true,
          answer: [expect.stringMatching(new RegExp(`/${encodeURIComponent(PHOTO_NAME)}$`))],
        });
      });
    });
  });
});
