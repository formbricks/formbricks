import { createId } from "@paralleldrive/cuid2";
import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { prisma } from "@formbricks/database";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { test } from "./lib/fixtures";
import { seedPublishedSurvey } from "./utils/seed";
import { openSeededSurveyInEditor } from "./utils/seeded-editor";

// A generated JPEG receives EXIF Orientation=6 so the complete browser path must normalize it once.
const orientedFixture = (dataUrl: string, type: string): Buffer => {
  const bytes = Buffer.from(dataUrl.split(",")[1], "base64");
  if (type !== "image/jpeg") return bytes;
  const app1 = Buffer.from([
    0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0,
    0, 6, 0, 0, 0, 0, 0, 0, 0,
  ]);
  return Buffer.concat([bytes.subarray(0, 2), app1, bytes.subarray(2)]);
};

// Real signing and object storage: this journey also belongs to the sidecar storage smoke job.
test.describe("Photo optimization @storage-smoke", () => {
  test("enables an existing HEIC question, retries prepared bytes, and saves a historical JPEG answer", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("Missing fixture workspace");
    const elementId = createId();
    const blocks: TSurveyBlock[] = [
      {
        id: createId(),
        name: "Photo",
        elements: [
          {
            id: elementId,
            code: "photo",
            type: TSurveyElementTypeEnum.FileUpload,
            headline: { default: "Upload photo evidence" },
            required: false,
            allowMultipleFiles: true,
            allowedFileExtensions: ["heic"],
            maxSizeInMB: 5,
          },
        ],
      },
    ];
    const survey = await seedPublishedSurvey({
      workspaceId: user.workspaceId,
      userId: user.id,
      status: "draft",
      elements: "none",
      endings: [{ id: createId(), type: "endScreen", headline: { default: "Thanks!" } }],
      data: { blocks },
    });
    await user.login();
    await openSeededSurveyInEditor(page, { workspaceId: user.workspaceId, surveyId: survey.id });
    await expect(page.getByRole("tab", { name: "Content", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Settings", exact: true }).last().click();
    const toggle = page.locator("#optimizePhotos");
    await expect(toggle).not.toBeChecked();
    const saving = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" && response.url().endsWith(`/api/internal/surveys/${survey.id}`)
    );
    await toggle.click();
    await page.getByRole("button", { name: "Activate", exact: true }).click();
    expect((await saving).status()).toBe(200);
    await expect
      .poll(async () => {
        const saved = await prisma.survey.findUniqueOrThrow({
          where: { id: survey.id },
          select: { blocks: true },
        });
        return (saved.blocks as TSurveyBlock[])[0].elements[0];
      })
      .toMatchObject({ optimizePhotos: true });
    // The original is 503 bytes; the prepared JPEG is smaller than this final-byte ceiling.
    const photo = blocks[0].elements[0];
    if (photo.type !== "fileUpload") throw new Error("Missing photo fixture");
    blocks[0].elements[0] = { ...photo, optimizePhotos: true, maxSizeInMB: 0.0003 };
    await prisma.survey.update({ where: { id: survey.id }, data: { status: "inProgress", blocks } });

    let processingWorkers = 0;
    page.on("worker", () => {
      processingWorkers++;
    });
    const requests: {
      fileName: string;
      optimizedPhoto?: boolean;
      retryUpload?: boolean;
      uploadToken?: string;
    }[] = [];
    const signedUrls: string[] = [];
    let lostAcknowledgement = false;
    await page.route("**/api/v1/client/*/storage", async (route) => {
      requests.push(route.request().postDataJSON() as (typeof requests)[number]);
      const response = await route.fetch();
      const body = (await response.json()) as { data: { signedUrl: string; fileUrl: string } };
      signedUrls.push(body.data.fileUrl);
      if (requests.length === 1) {
        await page.route(body.data.signedUrl, async (upload) => {
          if (upload.request().method() !== "POST" || lostAcknowledgement) return upload.continue();
          lostAcknowledgement = true;
          const accepted = await upload.fetch();
          expect(accepted.ok()).toBe(true);
          // The object is committed, but the respondent never receives its acknowledgement.
          await upload.abort("timedout");
        });
      }
      await route.fulfill({ response });
    });
    await page.goto(`/s/${survey.id}`);
    await page
      .locator('input[type="file"]')
      .filter({ visible: true })
      .setInputFiles("apps/web/app/api/internal/heic-conversions/lib/fixtures/tiny.heic");
    await expect(page.getByRole("button", { name: "Retry tiny.heic", exact: true })).toBeVisible();
    const signed = page.waitForResponse(
      (response) =>
        response.url().includes(`/api/v1/client/${user.workspaceId}/storage`) && response.status() === 200
    );
    await page.getByRole("button", { name: "Retry tiny.heic", exact: true }).click();
    const signingResponse = await signed;
    const payload = (await signingResponse.json()) as {
      data: { fileUrl: string; presignedFields: Record<string, string> };
    };
    await expect(page.getByRole("button", { name: "Delete tiny.heic", exact: true })).toBeVisible();
    expect(processingWorkers).toBe(1);
    expect(requests).toHaveLength(2);
    expect(lostAcknowledgement).toBe(true);
    expect(signedUrls).toEqual([payload.data.fileUrl, payload.data.fileUrl]);
    for (const request of requests)
      expect(request).toMatchObject({ fileName: "tiny.jpg", optimizedPhoto: true, retryUpload: true });
    expect(requests[0].uploadToken).toBeUndefined();
    expect(requests[1].uploadToken).toEqual(expect.any(String));
    expect(payload.data.fileUrl).toContain(`/elements/${elementId}/optimized-v1/`);
    const policy = JSON.parse(Buffer.from(payload.data.presignedFields.Policy, "base64").toString()) as {
      conditions: unknown[];
    };
    expect(policy.conditions).toContainEqual(["content-length-range", 0, Math.floor(0.0003 * 1024 * 1024)]);
    const downloaded = await page.request.get(payload.data.fileUrl);
    expect(downloaded.ok()).toBe(true);
    const output = await downloaded.body();
    expect(output.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(output.length).toBeLessThanOrEqual(0.0003 * 1024 * 1024);
    expect(output).not.toEqual(
      await readFile("apps/web/app/api/internal/heic-conversions/lib/fixtures/tiny.heic")
    );

    // New signing follows current settings, but a previously authorized JPEG stays a valid answer.
    blocks[0].elements[0] = { ...photo, optimizePhotos: false, allowedFileExtensions: ["pdf"] };
    await prisma.survey.update({ where: { id: survey.id }, data: { blocks } });
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await prisma.response.findFirst({ where: { surveyId: survey.id }, select: { data: true } }))?.data
      )
      .toMatchObject({ [elementId]: [payload.data.fileUrl] });
  });

  test("uploads native formats without the HEIC decoder and keeps successes when one photo fails", async ({
    page,
    users,
  }) => {
    const user = await users.create({ skipSurveySeed: true });
    if (!user.workspaceId) throw new Error("Missing fixture workspace");
    const elementId = createId();
    const survey = await seedPublishedSurvey({
      workspaceId: user.workspaceId,
      userId: user.id,
      elements: "none",
      endings: [{ id: createId(), type: "endScreen", headline: { default: "Thanks!" } }],
      data: {
        blocks: [
          {
            id: createId(),
            name: "Photos",
            elements: [
              {
                id: elementId,
                code: "photos",
                type: TSurveyElementTypeEnum.FileUpload,
                headline: { default: "Upload photos" },
                required: false,
                allowMultipleFiles: true,
                optimizePhotos: true,
                allowedFileExtensions: ["jpeg", "png", "webp"],
              },
            ],
          },
        ],
      },
    });
    await user.login();
    const decoderRequests: string[] = [];
    const signedFiles: Promise<{ data: { fileUrl: string } }>[] = [];
    page.on("request", (request) => {
      if (request.url().includes("fb-photo-heic-")) decoderRequests.push(request.url());
    });
    page.on("response", (response) => {
      if (response.url().includes(`/api/v1/client/${user.workspaceId}/storage`) && response.ok())
        signedFiles.push(response.json() as Promise<{ data: { fileUrl: string } }>);
    });
    await page.goto(`/s/${survey.id}`);
    const sources = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 3000;
      canvas.height = 2000;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#c04020";
      context.fillRect(0, 0, 3000, 2000);
      const jpeg = canvas.toDataURL("image/jpeg", 0.98);
      canvas.width = 32;
      canvas.height = 20;
      context.fillStyle = "#2040c0";
      context.fillRect(8, 4, 24, 16);
      return [
        { name: "opaque.jpeg", mimeType: "image/jpeg", data: jpeg },
        { name: "alpha.png", mimeType: "image/png", data: canvas.toDataURL("image/png") },
        { name: "webp.webp", mimeType: "image/webp", data: canvas.toDataURL("image/webp") },
      ];
    });
    await page
      .locator('input[type="file"]')
      .filter({ visible: true })
      .setInputFiles([
        ...sources.map((source) => ({
          name: source.name,
          mimeType: source.mimeType,
          buffer: orientedFixture(source.data, source.mimeType),
        })),
        { name: "broken.jpeg", mimeType: "image/jpeg", buffer: Buffer.from("invalid camera file") },
      ]);
    for (const source of sources)
      await expect(page.getByRole("button", { name: `Delete ${source.name}`, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry broken.jpeg", exact: true })).toBeVisible();
    expect(signedFiles).toHaveLength(3);
    expect(decoderRequests).toHaveLength(0);
    const files = await Promise.all(signedFiles);
    for (const file of files) {
      const response = await page.request.get(file.data.fileUrl);
      expect(response.ok()).toBe(true);
      const bytes = await response.body();
      const jpeg = file.data.fileUrl.endsWith(".jpg");
      expect(bytes.subarray(0, jpeg ? 2 : 8)).toEqual(
        jpeg ? Buffer.from([0xff, 0xd8]) : Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      );
      const dimensions = await page.evaluate(
        async ({ base64, type }) => {
          const blob = new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))], {
            type,
          });
          const image = await createImageBitmap(blob);
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          const alpha = context.getImageData(0, 0, 1, 1).data[3];
          const result = { width: image.width, height: image.height, alpha };
          image.close();
          return result;
        },
        { base64: bytes.toString("base64"), type: jpeg ? "image/jpeg" : "image/png" }
      );
      expect(dimensions).toEqual(
        jpeg ? { width: 1707, height: 2560, alpha: 255 } : { width: 32, height: 20, alpha: 0 }
      );
    }
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByRole("button", { name: "Retry broken.jpeg", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Remove broken.jpeg", exact: true }).click();
    await page.getByRole("button", { name: "Finish", exact: true }).click();
    await expect(page.getByText("Thanks!", { exact: true })).toBeVisible();
    await expect
      .poll(
        async () =>
          (await prisma.response.findFirst({ where: { surveyId: survey.id }, select: { data: true } }))?.data
      )
      .toMatchObject({ [elementId]: expect.arrayContaining(files.map((file) => file.data.fileUrl)) });
  });
});
