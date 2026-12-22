import { createId } from "@paralleldrive/cuid2";
import {
  type Browser,
  type CDPSession,
  type Locator,
  type Page,
  type TestInfo,
  expect,
} from "@playwright/test";
import { prisma } from "@formbricks/database";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { type UsersFixture } from "../fixtures/users";
import { seedPublishedSurvey } from "./seed";

const i18nValue = (value: string) => ({ default: value });

export const SIGNATURE_URL_PATTERN = (workspaceId: string, surveyId: string, elementId: string) =>
  new RegExp(
    `^/storage/${workspaceId}/private/surveys/${surveyId}/elements/${elementId}/signature--fid--[0-9a-f-]{36}\\.png$`
  );

// Next uploads the PNG before the card advances, so the next card can take longer than a plain click.
export const UPLOAD_TIMEOUT = 30_000;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type SeededSurvey = {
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
      blocks: data.blocks,
      endings: [{ id: createId(), type: "endScreen", headline: i18nValue("Thank you!") }],
    },
  });

  return survey.id;
};

/** Block 1 holds the Signature; block 2 a text question, so block 1's button is "Next", not "Finish". */
export const seedSignatureSurvey = async (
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

export const signatureCard = (page: Page, elementId: string): Locator =>
  page.locator(`div[id="${elementId}"]`);
export const signaturePad = (card: Locator): Locator => card.locator("canvas");
export const signatureStatus = (card: Locator): Locator => card.getByRole("status");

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

export const drawWithTouch = async (cdp: CDPSession, pad: Locator): Promise<void> => {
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

export const openAsRespondent = async (
  browser: Browser,
  baseURL: string | undefined,
  options: { hasTouch?: boolean } = {}
) => {
  const context = await browser.newContext({ baseURL, ...options });
  return { context, page: await context.newPage() };
};

export const startupFailures = (page: Page): string[] => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  return failures;
};

/** Counts the presigned-upload requests the survey bundle makes, so "no upload happened" is checkable. */
export const trackStorageUploads = (page: Page): string[] => {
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
export const readSignatureAnswer = async (surveyId: string, elementId: string): Promise<string> => {
  const responses = await prisma.response.findMany({ where: { surveyId }, select: { data: true } });
  const stored = responses
    .map((response) => (response.data as Record<string, unknown>)[elementId])
    .find((value) => typeof value === "string" && value !== "");
  return typeof stored === "string" ? stored : "";
};

/** The answer a response holds for an element. Responses are written asynchronously, so this polls. */
export const waitForSignatureAnswer = async (surveyId: string, elementId: string): Promise<string> => {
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
export const submitDrawnSignature = async (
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

/** A fetched signature must be the exported PNG: 900x450, opaque white page, dark ink. */
export const expectSignaturePng = async (page: Page, png: Buffer) => {
  expect(readPngSize(png)).toEqual({ width: 900, height: 450 });
  const { corner, inkPixels } = await inspectPixels(page, png);
  expect(corner, "opaque white background").toEqual([255, 255, 255, 255]);
  expect(inkPixels, "the signature has ink").toBeGreaterThan(100);
};

export const attachShot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
};
