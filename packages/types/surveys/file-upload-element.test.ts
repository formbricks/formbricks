import { describe, expect, test } from "vitest";
import { ZSurveyFileUploadElement } from "./elements";
import { ZSurveyFileUploadQuestion } from "./types";

const fileUploadElement = {
  id: "receipt",
  type: "fileUpload",
  headline: { default: "Upload your receipt" },
  required: false,
  allowMultipleFiles: false,
};

// ADR 0120: photo optimization is opt-in, and a missing value means off.
describe.each([
  ["ZSurveyFileUploadElement", ZSurveyFileUploadElement],
  ["ZSurveyFileUploadQuestion", ZSurveyFileUploadQuestion],
])("%s optimizePhotos", (_name, schema) => {
  test("keeps the value the author set", () => {
    expect(schema.parse({ ...fileUploadElement, optimizePhotos: true }).optimizePhotos).toBe(true);
    expect(schema.parse({ ...fileUploadElement, optimizePhotos: false }).optimizePhotos).toBe(false);
  });

  test("leaves it undefined when missing, without filling a default", () => {
    const parsed = schema.parse(fileUploadElement);

    expect(parsed.optimizePhotos).toBeUndefined();
    expect("optimizePhotos" in parsed).toBe(false);
  });

  test("refuses a value that is not a boolean", () => {
    expect(schema.safeParse({ ...fileUploadElement, optimizePhotos: "yes" }).success).toBe(false);
  });
});
