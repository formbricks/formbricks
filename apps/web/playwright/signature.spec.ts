import { createId } from "@paralleldrive/cuid2";
import {
  type APIRequestContext,
  type Browser,
  type CDPSession,
  type Locator,
  type Page,
  type TestInfo,
  expect,
} from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@formbricks/database";
import { type Prisma } from "@formbricks/database/prisma";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type UsersFixture } from "./fixtures/users";
import { test } from "./lib/fixtures";
import { clickUntilVisible } from "./utils/click-until";
import { seedPublishedSurvey, seedResponse } from "./utils/seed";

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
 * session cookie never reaches them. Where a stored response is only the precondition (the respondent who
 * skips, the signatures a delete removes), it is seeded instead of drawn.
 *
 * Storage is real here, not the mock the survey-builder specs install: deleting the response has to
 * make the object disappear, and the private URL has to demand the session. CI runs RustFS for this
 * (see e2e.yml); without S3 configured the whole file skips.
 */

const i18nValue = (value: string) => ({ default: value });

const SIGNATURE_URL_PATTERN = (workspaceId: string, surveyId: string, elementId: string) =>
  new RegExp(
    `^/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/signature--fid--[0-9a-f-]{36}\\.png$`
  );

// Next uploads the PNG before the card advances, so the next card can take longer than a plain click.
const UPLOAD_TIMEOUT = 30_000;

// Any PNG the app ships will do for a seeded signature: the delete journey only checks it is served.
const SEED_PNG = path.resolve(__dirname, "../public/favicon/android-chrome-192x192.png");

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type SeededSurvey = {
  surveyId: string;
  workspaceId: string;
  signatureId: string;
  /** The block-1 element's headline, to find its card in the summary. */
  headline: string;
};

const signatureElement = (id: string, headline: string, options: { required: boolean }) => ({
  id,
  type: TSurveyElementTypeEnum.Signature,
  headline: i18nValue(headline),
  required: options.required,
  allowTypedSignature: true,
});

const followUpElement = (id: string) => ({
  id,
  type: TSurveyElementTypeEnum.OpenText,
  headline: i18nValue("Anything else?"),
  required: false,
  inputType: "text" as const,
  charLimit: { enabled: false },
});

const createSurvey = async (
  owner: Awaited<ReturnType<UsersFixture["create"]>>,
  data: { name: string; blocks: TSurveyBlock[] }
): Promise<string> => {
  if (!owner.workspaceId) throw new Error("users.create() did not return a workspaceId");

  const survey = await seedPublishedSurvey({
    workspaceId: owner.workspaceId,
    userId: owner.id,
    name: data.name,
    elements: "none",
    data: {
      welcomeCard: { enabled: false, timeToFinish: false, showResponseCount: false },
      blocks: data.blocks as unknown as Prisma.InputJsonValue[],
      endings: [
        { id: createId(), type: "endScreen", headline: i18nValue("Thank you!") },
      ] as unknown as Prisma.InputJsonValue[],
    },
  });

  return survey.id;
};

/** Block 1 holds the Signature; block 2 a text question, so block 1's button is "Next", not "Finish". */
const seedSignatureSurvey = async (
  owner: Awaited<ReturnType<UsersFixture["create"]>>,
  options: { name: string; required: boolean }
): Promise<SeededSurvey> => {
  const signatureId = createId();
  const headline = `${options.name}: please sign`;
  const surveyId = await createSurvey(owner, {
    name: options.name,
    blocks: [
      {
        id: createId(),
        name: "Block 1",
        elements: [signatureElement(signatureId, headline, options)],
      },
      { id: createId(), name: "Block 2", elements: [followUpElement(createId())] },
    ] as unknown as TSurveyBlock[],
  });

  return { surveyId, workspaceId: owner.workspaceId as string, signatureId, headline };
};

// ---- Respondent side ------------------------------------------------------------------------------

const signatureCard = (page: Page, elementId: string): Locator => page.locator(`div[id="${elementId}"]`);
const signaturePad = (card: Locator): Locator => card.locator("canvas");
const signatureStatus = (card: Locator): Locator => card.getByRole("status");

/** A wavy two-pass stroke across the pad: long enough to count as signed. */
const waveAcross = (box: { x: number; y: number; width: number; height: number }) =>
  Array.from({ length: 24 }, (_, index) => {
    const progress = index / 23;
    return {
      x: box.x + box.width * (0.15 + 0.7 * progress),
      y: box.y + box.height * (0.5 + 0.25 * Math.sin(progress * Math.PI * 4)),
    };
  });

const padBox = async (pad: Locator) => {
  await expect(pad).toBeVisible();
  await pad.scrollIntoViewIfNeeded();
  // The survey's loading overlay covers the card for a moment after it renders, and raw mouse and CDP
  // touch events do not check what they land on. hover() waits until the pad itself receives events.
  await pad.hover();
  const box = await pad.boundingBox();
  if (!box) throw new Error("The signature pad has no layout box");
  return box;
};

const drawWithMouse = async (page: Page, pad: Locator): Promise<void> => {
  const [first, ...rest] = waveAcross(await padBox(pad));
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const point of rest) await page.mouse.move(point.x, point.y);
  await page.mouse.up();
};

const drawWithTouch = async (cdp: CDPSession, pad: Locator): Promise<void> => {
  const [first, ...rest] = waveAcross(await padBox(pad));
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: first.x, y: first.y, id: 1 }],
  });
  for (const point of rest) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: point.x, y: point.y, id: 1 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};

const openAsRespondent = async (
  browser: Browser,
  baseURL: string | undefined,
  options: { hasTouch?: boolean } = {}
) => {
  const context = await browser.newContext({ baseURL, ...options });
  return { context, page: await context.newPage() };
};

const startupFailures = (page: Page): string[] => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  return failures;
};

/** Counts the presigned-upload requests the survey bundle makes, so "no upload happened" is checkable. */
const trackStorageUploads = (page: Page): string[] => {
  const uploads: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/api\/v[12]\/client\/[^/]+\/storage$/.test(new URL(request.url()).pathname)
    ) {
      uploads.push(request.url());
    }
  });
  return uploads;
};

/** The answer a response currently holds for an element, or "" while there is none. */
const readSignatureAnswer = async (surveyId: string, elementId: string): Promise<string> => {
  const responses = await prisma.response.findMany({ where: { surveyId }, select: { data: true } });
  const stored = responses
    .map((response) => (response.data as Record<string, unknown>)[elementId])
    .find((value) => typeof value === "string" && value !== "");
  return typeof stored === "string" ? stored : "";
};

/** The answer a response holds for an element. Responses are written asynchronously, so this polls. */
const waitForSignatureAnswer = async (surveyId: string, elementId: string): Promise<string> => {
  let answer = "";
  await expect
    .poll(
      async () => {
        answer = await readSignatureAnswer(surveyId, elementId);
        return answer;
      },
      { timeout: 30_000, message: "The signed response should be stored" }
    )
    .not.toBe("");
  return answer;
};

/** Respondent signs by drawing, answers nothing else and finishes. Returns the stored storage URL. */
const submitDrawnSignature = async (
  browser: Browser,
  baseURL: string | undefined,
  seeded: SeededSurvey
): Promise<string> => {
  const { context, page } = await openAsRespondent(browser, baseURL);
  try {
    await page.goto(`/s/${seeded.surveyId}`);
    const card = signatureCard(page, seeded.signatureId);
    await drawWithMouse(page, signaturePad(card));
    await expect(signatureStatus(card)).toHaveText("Signed");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    // Next creates the response; finishing while that request is still in flight can leave the survey
    // on "Sending responses…", so wait for the stored answer before pressing Finish.
    const answer = await waitForSignatureAnswer(seeded.surveyId, seeded.signatureId);
    await page.getByRole("button", { name: "Finish" }).click();
    await expect(page.getByText("Thank you!")).toBeVisible({ timeout: 60_000 });
    return answer;
  } finally {
    await context.close();
  }
};

/**
 * A stored signed response without driving the pad: a PNG goes through the same client storage route the
 * survey bundle calls when Next uploads a signature, and the response holds the URL it answers. For the
 * journeys whose subject is what happens to a stored signature, not how it was drawn.
 */
const seedSignedResponse = async (request: APIRequestContext, seeded: SeededSurvey): Promise<string> => {
  const upload = await request.post(`/api/v1/client/${seeded.workspaceId}/storage`, {
    data: {
      fileName: "signature.png",
      fileType: "image/png",
      surveyId: seeded.surveyId,
      elementId: seeded.signatureId,
    },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const { data } = (await upload.json()) as {
    data: { signedUrl: string; presignedFields: Record<string, string>; fileUrl: string };
  };

  const stored = await request.post(data.signedUrl, {
    multipart: {
      ...data.presignedFields,
      file: { name: "signature.png", mimeType: "image/png", buffer: await readFile(SEED_PNG) },
    },
  });
  expect(stored.ok(), await stored.text()).toBe(true);

  await seedResponse({ surveyId: seeded.surveyId, data: { [seeded.signatureId]: data.fileUrl } });
  return data.fileUrl;
};

// ---- PNG checks -----------------------------------------------------------------------------------

const readPngSize = (png: Buffer): { width: number; height: number } => {
  expect(png.subarray(0, 8).equals(PNG_MAGIC), "the body starts with the PNG signature").toBe(true);
  // The IHDR chunk follows the 8-byte signature: length(4) "IHDR"(4) width(4) height(4).
  expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
};

/** Decodes the PNG in the browser and reports its backdrop and ink, which the file header cannot tell. */
const inspectPixels = (page: Page, png: Buffer) =>
  page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2d context");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let inkPixels = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset] < 90 && data[offset + 1] < 90 && data[offset + 2] < 90) inkPixels += 1;
    }
    return { corner: Array.from(data.slice(0, 4)), inkPixels };
  }, png.toString("base64"));

/** A fetched signature must be the exported PNG: 900x300, opaque white page, dark ink. */
const expectSignaturePng = async (page: Page, png: Buffer) => {
  expect(readPngSize(png)).toEqual({ width: 900, height: 300 });
  const { corner, inkPixels } = await inspectPixels(page, png);
  expect(corner, "opaque white background").toEqual([255, 255, 255, 255]);
  expect(inkPixels, "the signature has ink").toBeGreaterThan(100);
};

const attachShot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
};

// ---- Tests ----------------------------------------------------------------------------------------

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

    // Two respondents: one signs, one passes over the optional element.
    const answer = await submitDrawnSignature(browser, baseURL, seeded);
    expect(answer).toMatch(SIGNATURE_URL_PATTERN(seeded.workspaceId, seeded.surveyId, seeded.signatureId));

    // The second passed over the optional element: how the survey records a skip is not this journey's
    // subject, so that response is seeded.
    await seedResponse({ surveyId: seeded.surveyId, data: {} });
    await expect.poll(() => prisma.response.count({ where: { surveyId: seeded.surveyId } })).toBe(2);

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
      // The element's summary card: the innermost element holding both its header and its signature list.
      const summary = page
        .locator("div")
        .filter({ has: page.getByTestId(`element-summary-header-${seeded.signatureId}`) })
        .filter({ has: page.getByTestId("signature-summary-list") })
        .last();
      await expect(summary.getByText("Signed", { exact: true })).toBeVisible();
      await expect(summary.getByText("Skipped", { exact: true })).toBeVisible();
      await expect(summary.getByText("1 response", { exact: true })).toHaveCount(2);

      const thumbnails = summary.locator(
        '[data-testid="signature-summary-list"] li button[aria-label="Open response details"]'
      );
      await expect(thumbnails).toHaveCount(1);
      await attachShot(page, testInfo, "summary");
      await clickUntilVisible(thumbnails, page.getByTestId("signature-response"));
      await page.keyboard.press("Escape");
    });

    await test.step("the responses table shows the signature thumbnail", async () => {
      await page.goto(`${base}/responses`);
      const table = page.getByTestId("response-table").locator("table");
      await expect(table).toBeVisible();
      const thumbnail = table.locator('[data-testid="signature-response-thumbnail"]');
      await expect(thumbnail).toHaveCount(1);
      const image = thumbnail.getByRole("img", { name: "Signature" });
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBe(900);
      await thumbnail.scrollIntoViewIfNeeded();
      await attachShot(page, testInfo, "table-thumbnail");
    });

    await test.step("the response card shows the image and downloads the same PNG", async () => {
      const card = page.getByTestId("signature-response");
      await clickUntilVisible(
        page.getByRole("row").filter({ has: page.getByTestId("signature-response-thumbnail") }),
        card
      );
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
    const request = page.context().request;
    const doomedUrl = await seedSignedResponse(request, doomed);
    const bystanderUrl = await seedSignedResponse(request, bystander);

    await owner.login();

    await test.step("both PNGs are served to the owner before the delete", async () => {
      for (const url of [doomedUrl, bystanderUrl]) {
        const response = await request.get(url);
        expect(response.status(), url).toBe(200);
        expect(response.headers()["content-type"]).toContain("image/png");
      }
    });

    await test.step("deleting the response in the owner UI removes its PNG", async () => {
      await page.goto(`/workspaces/${doomed.workspaceId}/surveys/${doomed.surveyId}/responses`);
      const thumbnail = page.locator('[data-testid="signature-response-thumbnail"]');
      await expect(thumbnail).toHaveCount(1);
      const deleteResponse = page.getByRole("button", { name: "Delete response" });
      await clickUntilVisible(page.getByRole("row").filter({ has: thumbnail }), deleteResponse);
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
