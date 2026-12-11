import { describe, expect, test } from "vitest";
import { SURVEY_SAVE_MAX_BODY_BYTES } from "@/app/api/internal/surveys/[surveyId]/lib/limits";
import { V3_SURVEY_DOCUMENT_MAX_BYTES, getV3SurveyDocumentSizeIssue } from "./stored-size";

/** A document whose JSON is exactly `bytes` long: `{"t":"…"}` is 8 bytes around the text. */
const documentOf = (bytes: number) => ({ t: "x".repeat(bytes - 8) });

describe("getV3SurveyDocumentSizeIssue (ENG-7264)", () => {
  test("leaves 1 MiB of the editor's save cap for what a save adds", () => {
    expect(V3_SURVEY_DOCUMENT_MAX_BYTES).toBe(SURVEY_SAVE_MAX_BODY_BYTES - 1024 * 1024);
  });

  test("accepts a document at the limit and refuses one byte past it", () => {
    expect(getV3SurveyDocumentSizeIssue(documentOf(V3_SURVEY_DOCUMENT_MAX_BYTES))).toBeNull();
    expect(getV3SurveyDocumentSizeIssue(documentOf(V3_SURVEY_DOCUMENT_MAX_BYTES + 1))).toMatchObject({
      name: "blocks",
      code: "limit_exceeded",
    });
  });

  test("counts bytes, not characters", () => {
    // Half the limit in three-byte characters is one and a half times the limit in bytes.
    expect(getV3SurveyDocumentSizeIssue({ t: "€".repeat(V3_SURVEY_DOCUMENT_MAX_BYTES / 2) })).not.toBeNull();
  });

  test("lets a survey already past the limit be written as long as the write does not grow it", () => {
    const stored = documentOf(V3_SURVEY_DOCUMENT_MAX_BYTES + 100);
    expect(getV3SurveyDocumentSizeIssue(documentOf(V3_SURVEY_DOCUMENT_MAX_BYTES + 100), stored)).toBeNull();
    expect(getV3SurveyDocumentSizeIssue(documentOf(V3_SURVEY_DOCUMENT_MAX_BYTES + 50), stored)).toBeNull();
    expect(
      getV3SurveyDocumentSizeIssue(documentOf(V3_SURVEY_DOCUMENT_MAX_BYTES + 101), stored)
    ).not.toBeNull();
  });
});
