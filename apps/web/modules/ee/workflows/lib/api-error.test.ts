import { describe, expect, test } from "vitest";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  classifyWorkflowSaveError,
  getWorkflowApiErrorMessage,
  isScheduleLimitRefusal,
  isTriggerSurveyRestrictedRefusal,
} from "@/modules/ee/workflows/lib/api-error";

const rejected = (detail: string) => new V3ApiError({ status: 422, detail });
const gatewayError = (status: number) => new V3ApiError({ status, detail: "Bad Gateway" });

describe("getWorkflowApiErrorMessage", () => {
  test("surfaces the server-authored detail of an API problem response", () => {
    expect(getWorkflowApiErrorMessage(rejected("Definition is invalid."), "fallback")).toBe(
      "Definition is invalid."
    );
  });

  test.each([
    // parseV3ApiError leaves `detail` empty when the response carries no problem body.
    ["a V3ApiError with an empty detail", rejected("")],
    ["a V3ApiError with a whitespace-only detail", rejected("   ")],
    // The strings this helper exists to keep off the screen.
    ["an offline fetch rejection", new TypeError("Failed to fetch")],
    ["a Firefox offline fetch rejection", new TypeError("NetworkError when attempting to fetch resource.")],
    ["the mutation timeout", new DOMException("The operation timed out.", "TimeoutError")],
    ["an unexpected Error", new Error("kaboom")],
    ["a non-Error throw", "kaboom"],
    ["a thrown undefined", undefined],
    // Gateway text is not copy we authored, so it must not reach the user.
    ["a 500", gatewayError(500)],
    ["a 502", gatewayError(502)],
    ["a 503", gatewayError(503)],
    ["a 504", gatewayError(504)],
  ])("falls back to the caller's copy for %s", (_label, error) => {
    expect(getWorkflowApiErrorMessage(error, "fallback")).toBe("fallback");
  });
});

describe("classifyWorkflowSaveError", () => {
  test("treats an API problem response as rejected", () => {
    expect(classifyWorkflowSaveError(rejected("Definition is invalid."))).toBe("rejected");
  });

  test.each([
    ["an offline fetch rejection", new TypeError("Failed to fetch")],
    ["the mutation timeout", new DOMException("The operation timed out.", "TimeoutError")],
    ["a non-Error throw", "kaboom"],
    // A restarting server or a proxy hiccup says nothing about the draft, so it stays retryable.
    ["a 500", gatewayError(500)],
    ["a 502", gatewayError(502)],
    ["a 503", gatewayError(503)],
    ["a 504", gatewayError(504)],
  ])("treats %s as unreachable", (_label, error) => {
    expect(classifyWorkflowSaveError(error)).toBe("unreachable");
  });

  test.each([
    ["a 400", 400],
    ["a 404", 404],
    ["a 422", 422],
    ["a 499", 499],
  ])("treats %s as a refusal that must not auto-retry", (_label, status) => {
    expect(classifyWorkflowSaveError(new V3ApiError({ status, detail: "Nope." }))).toBe("rejected");
  });
});

describe("isScheduleLimitRefusal", () => {
  test("recognises enable's refusal of one Schedule workflow too many, by its code on the trigger", () => {
    const refusal = (code?: string) =>
      new V3ApiError({
        status: 422,
        detail: "Could not enable the workflow",
        invalid_params: [{ name: "definition.trigger", reason: "x", code }],
      });
    expect(isScheduleLimitRefusal(refusal("limit_exceeded"))).toBe(true);
    expect(isScheduleLimitRefusal(refusal())).toBe(false);
    expect(isScheduleLimitRefusal(gatewayError(502))).toBe(false);
  });
});

describe("isTriggerSurveyRestrictedRefusal", () => {
  const notExecutable = (reason: string, name = "definition.trigger.config.surveyId") =>
    new V3ApiError({ status: 422, detail: "Workflow is not executable", invalid_params: [{ name, reason }] });

  test("recognises the pre-flight's refusal of a restricted trigger survey", () => {
    expect(
      isTriggerSurveyRestrictedRefusal(
        notExecutable(
          "The referenced survey is not visible to the whole workspace, so workflows cannot use it."
        )
      )
    ).toBe(true);
  });

  test("ignores other refusals of the same field, other fields, and errors that never reached the API", () => {
    expect(
      isTriggerSurveyRestrictedRefusal(
        notExecutable("The referenced survey does not exist in this workspace.")
      )
    ).toBe(false);
    expect(
      isTriggerSurveyRestrictedRefusal(
        notExecutable("not visible to the whole workspace", "definition.trigger.config.endingCardIds")
      )
    ).toBe(false);
    expect(isTriggerSurveyRestrictedRefusal(new Error("Failed to fetch"))).toBe(false);
    expect(isTriggerSurveyRestrictedRefusal(gatewayError(502))).toBe(false);
  });
});
