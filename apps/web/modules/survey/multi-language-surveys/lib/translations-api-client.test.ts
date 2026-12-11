import { afterEach, describe, expect, test, vi } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TTranslationsPreviewRead } from "@/modules/survey/translations-excel/types";
import { uploadTranslationsFile } from "./translations-api-client";

const read: TTranslationsPreviewRead = {
  languages: [],
  rows: [],
  info: null,
  issues: [],
  truncatedSuffix: " [truncated]",
  fallbackDefault: "Please specify",
};

const file = () => new File(["xlsx-bytes"], "translations.xlsx");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("uploadTranslationsFile", () => {
  test("posts the file as multipart to the survey's preview route and returns its data", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: read }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await uploadTranslationsFile({ surveyId: "clsurvey0000000000000001", file: file() });

    expect(result).toEqual(read);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/internal/surveys/clsurvey0000000000000001/translations/preview",
      expect.objectContaining({ method: "POST", body: expect.any(FormData) })
    );
    // The browser frames the multipart body and sets Content-Type with its boundary; our own would break it.
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty("headers");
  });

  test("throws the API's problem as a V3ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            type: "about:blank",
            title: "Unprocessable Content",
            status: 422,
            detail: "The translations file is not valid.",
            requestId: "req_1",
            code: "translations_file_invalid",
          }),
          { status: 422, headers: { "Content-Type": "application/problem+json" } }
        )
      )
    );

    await expect(
      uploadTranslationsFile({ surveyId: "clsurvey0000000000000001", file: file() })
    ).rejects.toBeInstanceOf(V3ApiError);
  });
});
