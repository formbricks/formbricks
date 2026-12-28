import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum, isSurveyElementType } from "./constants";

describe("isSurveyElementType", () => {
  test.each(Object.values(TSurveyElementTypeEnum))("is true for the element type %s", (type) => {
    expect(isSurveyElementType(type)).toBe(true);
  });

  test("is false for a string that names no element type, such as a half-streamed one", () => {
    expect(isSurveyElementType("multipleCh")).toBe(false);
    expect(isSurveyElementType("endScreen")).toBe(false);
    expect(isSurveyElementType("")).toBe(false);
    expect(isSurveyElementType(undefined)).toBe(false);
  });
});
