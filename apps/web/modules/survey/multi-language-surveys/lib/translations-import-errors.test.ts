import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { getTranslationsErrorMessage } from "./translations-import-errors";

const t = ((key: string) => key) as unknown as TFunction;

const apiError = (
  status: number,
  code: string | undefined,
  invalidParams?: { name: string; reason: string; code?: string; identifier?: string }[]
): V3ApiError =>
  new V3ApiError({
    status,
    detail: "server detail",
    code,
    invalid_params: invalidParams,
  });

const messageOf = (error: unknown) => getTranslationsErrorMessage(error, t);

describe("getTranslationsErrorMessage", () => {
  test("maps the route's problem codes", () => {
    expect(messageOf(apiError(422, "translations_file_not_recognized"))).toBe(
      "workspace.surveys.translations.import.errors.not_translations"
    );
    expect(messageOf(apiError(422, "translations_file_is_survey_export"))).toBe(
      "workspace.surveys.translations.import.errors.survey_export"
    );
    expect(messageOf(apiError(422, "translations_file_from_another_survey"))).toBe(
      "workspace.surveys.translations.import.errors.other_survey"
    );
  });

  test("maps the invalid-file reason the route carries", () => {
    expect(
      messageOf(
        apiError(422, "translations_file_invalid", [
          { name: "file", reason: "invalid", identifier: "no_language_columns" },
        ])
      )
    ).toBe("workspace.surveys.translations.import.errors.no_language_columns");
    expect(
      messageOf(
        apiError(422, "translations_file_invalid", [
          { name: "file", reason: "invalid", identifier: "unexpected" },
        ])
      )
    ).toBe("workspace.surveys.translations.import.errors.invalid_file");
  });

  test("maps upload refusals by status and parameter code", () => {
    expect(messageOf(apiError(413, undefined))).toBe(
      "workspace.surveys.translations.import.errors.file_too_large"
    );
    expect(messageOf(apiError(415, undefined))).toBe("workspace.surveys.translations.import.errors.not_xlsx");
    expect(
      messageOf(apiError(422, undefined, [{ name: "file", reason: "unreadable", code: "file_unreadable" }]))
    ).toBe("workspace.surveys.translations.import.errors.unreadable");
    expect(
      messageOf(
        apiError(422, undefined, [{ name: "file", reason: "too large", code: "document_limit_exceeded" }])
      )
    ).toBe("workspace.surveys.translations.import.errors.too_large");
  });

  test("says an upload is already running or the server is busy, from the shared upload pool", () => {
    expect(messageOf(apiError(429, "concurrency_limit_reached"))).toBe(
      "workspace.surveys.translations.import.errors.upload_running"
    );
    expect(messageOf(apiError(503, "capacity_reached"))).toBe(
      "workspace.surveys.translations.import.errors.busy"
    );
  });

  test("returns null for an unknown failure", () => {
    expect(messageOf(apiError(500, undefined))).toBeNull();
    expect(messageOf(new Error("network"))).toBeNull();
  });
});
