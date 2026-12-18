import { expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Page } from "playwright";
import { logger } from "@formbricks/logger";

const MOCK_STORAGE_UPLOAD_PATH = "/__playwright__/mock-storage-upload";

type MockStorageFileFixture = {
  name: string;
  mimeType: string;
  buffer: Buffer;
  publicAssetPath?: string;
};

export const PLAYWRIGHT_PICTURE_SELECTION_FILES: MockStorageFileFixture[] = [
  {
    name: "playwright-choice-1.png",
    mimeType: "image/png",
    buffer: readFileSync(resolve(process.cwd(), "apps/web/public/logo-transparent.png")),
    publicAssetPath: "/logo-transparent.png",
  },
  {
    name: "playwright-choice-2.png",
    mimeType: "image/png",
    buffer: readFileSync(resolve(process.cwd(), "apps/web/public/favicon/android-chrome-192x192.png")),
    publicAssetPath: "/favicon/android-chrome-192x192.png",
  },
];

const PLAYWRIGHT_STORAGE_FILE_FIXTURES = new Map(
  PLAYWRIGHT_PICTURE_SELECTION_FILES.map((file) => [file.name, file] as const)
);

const DEFAULT_MOCK_STORAGE_FILE_FIXTURE: MockStorageFileFixture = {
  name: "mock-file.svg",
  mimeType: "image/svg+xml",
  buffer: Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#0f172a"/><circle cx="32" cy="32" r="18" fill="#22c55e"/></svg>`,
    "utf8"
  ),
};

const getMockStorageFileUrl = ({
  appOrigin,
  fileName,
  accessType,
  storageId = "playwright-mock",
  filePathSegments = [],
}: {
  appOrigin: string;
  fileName: string;
  accessType: "public" | "private";
  storageId?: string;
  filePathSegments?: string[];
}): string => {
  if (accessType === "public") {
    const fixture = PLAYWRIGHT_STORAGE_FILE_FIXTURES.get(fileName);

    if (fixture?.publicAssetPath) {
      return new URL(fixture.publicAssetPath, appOrigin).toString();
    }
  }

  return `/storage/${storageId}/${accessType}/${[...filePathSegments, encodeURIComponent(fileName)].join("/")}`;
};

/** A file as it reached the mock storage: the name and type the client asked to store, and the bytes. */
export interface CapturedStorageUpload {
  fileName: string;
  fileType: string | undefined;
  bytes: Buffer;
}

/**
 * Survey builder E2E tests exercise survey authoring and response flows.
 * They are not the right place to depend on browser reachability to a real object-storage sidecar,
 * especially when some CI browsers run remotely. Mock the storage boundary so these tests stay scoped
 * to survey behavior, while real storage compatibility is covered by dedicated smoke/integration checks.
 *
 * `onUpload` gets every file the browser posts to storage, for a spec about what actually uploads.
 */
export const mockStorageUploads = async (
  page: Page,
  { onUpload }: { onUpload?: (upload: CapturedStorageUpload) => void } = {}
): Promise<void> => {
  // The storage POST names the file; the upload POST after it carries the bytes under that name.
  const fileTypes = new Map<string, string | undefined>();

  await page.route("**/api/v1/management/storage", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }

    const payload = route.request().postDataJSON() as { fileName?: string } | undefined;
    const fileName = payload?.fileName ?? "uploaded-file.bin";
    const appOrigin = new URL(route.request().url()).origin;

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          signedUrl: `${appOrigin}${MOCK_STORAGE_UPLOAD_PATH}/${encodeURIComponent(fileName)}`,
          presignedFields: {
            key: fileName,
          },
          fileUrl: getMockStorageFileUrl({ appOrigin, fileName, accessType: "public" }),
          signingData: null,
          updatedFileName: fileName,
        },
      }),
    });
  });

  await page.route(
    (url) => {
      const pathname = url.pathname;
      const segments = pathname.split("/").filter(Boolean);

      return (
        segments.length === 5 &&
        segments[0] === "api" &&
        segments[1] === "v1" &&
        segments[2] === "client" &&
        segments[4] === "storage"
      );
    },
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }

      const payload = route.request().postDataJSON() as
        | { fileName?: string; fileType?: string; surveyId?: string; elementId?: string }
        | undefined;
      const fileName = payload?.fileName ?? "uploaded-file.bin";
      fileTypes.set(fileName, payload?.fileType);
      const requestUrl = new URL(route.request().url());
      const appOrigin = requestUrl.origin;
      const workspaceId = requestUrl.pathname.split("/").filter(Boolean)[3] ?? "playwright-mock";
      const filePathSegments =
        payload?.surveyId && payload?.elementId
          ? ["surveys", payload.surveyId, "elements", payload.elementId]
          : [];

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            signedUrl: `${appOrigin}${MOCK_STORAGE_UPLOAD_PATH}/${encodeURIComponent(fileName)}`,
            presignedFields: {
              key: fileName,
            },
            fileUrl: getMockStorageFileUrl({
              appOrigin,
              fileName,
              accessType: "private",
              storageId: workspaceId,
              filePathSegments,
            }),
            signingData: null,
            updatedFileName: fileName,
          },
        }),
      });
    }
  );

  await page.route(`**${MOCK_STORAGE_UPLOAD_PATH}/**`, async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }

    if (onUpload) {
      const request = route.request();
      const fileName = decodeURIComponent(new URL(request.url()).pathname.split("/").pop() ?? "");
      const form = await new Response(new Uint8Array(request.postDataBuffer() ?? []), {
        headers: { "content-type": request.headers()["content-type"] ?? "" },
      }).formData();
      const file = form.get("file");
      if (!(file instanceof Blob)) throw new Error(`The upload of "${fileName}" carried no file part`);
      onUpload({ fileName, fileType: fileTypes.get(fileName), bytes: Buffer.from(await file.arrayBuffer()) });
    }

    await route.fulfill({
      status: 201,
      contentType: "application/xml",
      body: `<?xml version="1.0" encoding="UTF-8"?><PostResponse><Location>${MOCK_STORAGE_UPLOAD_PATH}</Location></PostResponse>`,
    });
  });

  await page.route("**/storage/**", async (route) => {
    if (!["GET", "HEAD"].includes(route.request().method())) {
      await route.fallback();
      return;
    }

    const fileName = decodeURIComponent(route.request().url().split("/").pop() ?? "");
    const fixture = PLAYWRIGHT_STORAGE_FILE_FIXTURES.get(fileName) ?? DEFAULT_MOCK_STORAGE_FILE_FIXTURE;

    await route.fulfill({
      status: 200,
      contentType: fixture.mimeType,
      body: route.request().method() === "HEAD" ? "" : fixture.buffer,
    });
  });
};

export const uploadFileForFileUploadQuestion = async (page: Page) => {
  try {
    const fileInput = page.locator('input[type="file"]');
    const response1 = await fetch("https://formbricks-cdn.s3.eu-central-1.amazonaws.com/puppy-1-small.jpg");
    const response2 = await fetch("https://formbricks-cdn.s3.eu-central-1.amazonaws.com/puppy-2-small.jpg");
    const buffer1 = Buffer.from(await response1.arrayBuffer());
    const buffer2 = Buffer.from(await response2.arrayBuffer());

    await fileInput.setInputFiles([
      {
        name: "puppy-1-small.jpg",
        mimeType: "image/jpeg",
        buffer: buffer1,
      },
      {
        name: "puppy-2-small.jpg",
        mimeType: "image/jpeg",
        buffer: buffer2,
      },
    ]);
  } catch (error) {
    logger.error(error, "Error uploading files");
  }
};

export const waitForPendingFileUploads = async (page: Page): Promise<void> => {
  await expect(page.locator("svg.animate-spin.text-slate-700")).toHaveCount(0, { timeout: 60000 });
  await expect(page.getByText("Some files failed to upload")).toHaveCount(0);
  await expect(page.getByText("No files were uploaded")).toHaveCount(0);
  await expect(page.getByText("Invalid file name, please rename your file and try again")).toHaveCount(0);
};

export const uploadImageChoicesForPictureSelection = async (page: Page) => {
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(PLAYWRIGHT_PICTURE_SELECTION_FILES);

  try {
    await waitForPendingFileUploads(page);
  } catch (error) {
    logger.error(error, "Error waiting for file uploads to finish");
    throw error;
  }
};
