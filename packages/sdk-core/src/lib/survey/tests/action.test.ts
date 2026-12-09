import { afterEach, describe, expect, test, vi } from "vitest";
import { makeActionClass, makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { createSetUpHarness } from "@/tests/harness";

/*
 * Moved from packages/js-core/src/lib/survey/tests/action.test.ts, driven through the `track` command.
 * Not moved: `trackNoCodeAction`, which only no-code actions call (web build, ENG-7734).
 */

afterEach(() => {
  vi.useRealTimers();
});

// A code action whose key (what `track` names) differs from its name (what triggers match).
const checkout = makeActionClass("Checkout clicked", { key: "checkout-code" });

describe("track", () => {
  test("logs and announces the action under the code it was tracked with", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [], actionClasses: [checkout] }),
    });

    expect(await harness.run("track", { code: "checkout-code" })).toMatchObject({ ok: true });

    expect(harness.logs("debug")).toContain('Formbricks: Action "checkout-code" tracked');
    expect(harness.logs("debug")).toContain("No active surveys to display");
    // Announced even without a matching survey: funnel analytics wants the misses too.
    expect(harness.events("formbricks_action_tracked")).toEqual([{ action: "checkout-code" }]);
  });

  test("triggers a survey whose trigger names the action", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({ id: "on-checkout", triggers: [{ actionClass: checkout }] }),
          makeSurvey({ id: "on-other", triggers: [{ actionClass: makeActionClass("other") }] }),
        ],
      }),
    });

    await harness.run("track", { code: "checkout-code" });

    expect(harness.shownSurveyIds()).toEqual(["on-checkout"]);
  });

  test("goes through several matching surveys in the server's order; the first one shows", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({
        surveys: [
          makeSurvey({ id: "survey-1", triggers: [{ actionClass: checkout }] }),
          makeSurvey({ id: "survey-2", triggers: [{ actionClass: checkout }] }),
        ],
      }),
    });

    await harness.run("track", { code: "checkout-code" });

    expect(harness.shownSurveyIds()).toEqual(["survey-1"]);
    expect(harness.logs("debug")).toContain("A survey is already running. Skipping.");
  });

  test("answers an unknown code with invalid_input naming it", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [], actionClasses: [checkout] }),
    });

    const result = await harness.run("track", { code: "unknown-code" });

    // The old JS Core returned `invalid_code`; the bridge maps it to `invalid_input` (ENG-7623 #7).
    expect(result).toMatchObject({
      error: {
        code: "invalid_input",
        message:
          "Action with identifier 'unknown-code' is unknown. Please add this action in Formbricks in order to use it via the SDK action tracking.",
      },
    });
    expect(harness.events("formbricks_action_tracked")).toEqual([]);
  });

  test("a no-code action with the same key isn't a code action", async () => {
    const noCode = makeActionClass("page view", { key: "page-view", type: "noCode" });
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [], actionClasses: [noCode] }),
    });

    expect(await harness.run("track", { code: "page-view" })).toMatchObject({
      error: { code: "invalid_input" },
    });
  });

  test("passes the track call's hidden fields to the survey it shows", async () => {
    const harness = await createSetUpHarness({
      workspace: makeWorkspaceState({ surveys: [makeSurvey({ triggers: [{ actionClass: checkout }] })] }),
    });

    await harness.run("track", { code: "checkout-code", properties: { hiddenFields: { orderId: "o-1" } } });

    expect(harness.messages("survey.show")[0].props.hiddenFieldsRecord).toEqual({ orderId: "o-1" });
  });
});
