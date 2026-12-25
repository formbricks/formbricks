import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST as importPOST } from "@/app/api/internal/surveys/import/stream/route";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { SURVEY_IMPORT_RETRY_AFTER_SECONDS } from "@/modules/survey/import/limits";
import { POST as previewPOST } from "./route";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  previewTranslationsOperation: vi.fn(),
  streamSurveyImport: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/app/lib/api/api-error-reporter", () => ({ reportApiError: vi.fn() }));
vi.mock("./lib/operations", () => ({ previewTranslationsOperation: mocks.previewTranslationsOperation }));
vi.mock("@/app/api/internal/surveys/import/lib/operations", () => ({
  streamSurveyImport: mocks.streamSurveyImport,
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

const surveyId = "clxx1234567890123456789012";
const workspaceId = "clyy1234567890123456789012";

const multipart = (url: string, fields: [string, string | File][]) => {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  return new NextRequest(url, { method: "POST", body: form, headers: SAME_ORIGIN_HEADERS });
};

const postPreview = () =>
  previewPOST(
    multipart(`http://localhost/api/internal/surveys/${surveyId}/translations/preview`, [
      ["file", new File(["xlsx"], "translations.xlsx")],
    ]),
    { params: Promise.resolve({ surveyId }) }
  );

const postImport = () =>
  importPOST(
    multipart("http://localhost/api/internal/surveys/import/stream", [
      ["workspaceId", workspaceId],
      ["file", new File(["{}"], "survey.json")],
    ]),
    {}
  );

/** A response whose body stays open until `finish()`, like an import still running. */
const openStream = () => {
  let finish: () => void = () => undefined;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        finish = () => controller.close();
      },
    })
  );
  return { response, finish: () => finish() };
};

/** A promise and the function that settles it, like a preview still reading its workbook. */
const pending = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

// The preview reads its workbook with the survey import's reader, so it takes its slot from the import's
// pool (`surveyImportConcurrency`): one upload per user across every import entry point. The dialog words the 429.
describe("POST /api/internal/surveys/{surveyId}/translations/preview: the shared upload pool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user_1" }, expires: "2099-01-01" });
    mocks.applyRateLimit.mockResolvedValue(undefined);
  });

  test("answers 429 while the same user has an import running", async () => {
    const running = openStream();
    mocks.streamSurveyImport.mockImplementationOnce(() => Promise.resolve(running.response));

    const importing = await postImport();
    const preview = await postPreview();

    expect(importing.status).toBe(200);
    expect(preview.status).toBe(429);
    expect(preview.headers.get("Retry-After")).toBe(String(SURVEY_IMPORT_RETRY_AFTER_SECONDS));
    await expect(preview.json()).resolves.toMatchObject({ code: "concurrency_limit_reached" });
    expect(mocks.previewTranslationsOperation).not.toHaveBeenCalled();

    const done = importing.text();
    running.finish();
    await done;
  });

  test("holds the user's slot while it reads, so an import waits for it", async () => {
    const reading = pending<Response>();
    mocks.previewTranslationsOperation.mockImplementationOnce(() => reading.promise);

    const preview = postPreview();
    await vi.waitFor(() => expect(mocks.previewTranslationsOperation).toHaveBeenCalled());
    const importing = await postImport();

    expect(importing.status).toBe(429);
    await expect(importing.json()).resolves.toMatchObject({ code: "concurrency_limit_reached" });

    reading.resolve(Response.json({ rows: [] }));
    const answered = await preview;
    expect(answered.status).toBe(200);
    await answered.text();

    // The slot is released once the preview's answer has been sent.
    mocks.streamSurveyImport.mockImplementationOnce(() => Promise.resolve(new Response("{}\n")));
    const next = await postImport();
    expect(next.status).toBe(200);
    await next.text();
  });
});
