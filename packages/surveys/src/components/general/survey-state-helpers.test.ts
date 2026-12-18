import { describe, expect, test, vi } from "vitest";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState } from "@/lib/survey-state";
import { recoverResponseIdFromDisplay, restoreSurveyStateFromSnapshot } from "./survey-state-helpers";

const progress = { responseData: {}, ttc: {}, currentVariables: {} };

describe("restoreSurveyStateFromSnapshot", () => {
  test("keeps a response ID's unproven owner, so the ending never gets it", () => {
    const saved = new SurveyState("survey");
    saved.updateResponseId("other-run-response");
    saved.responseOwnerUnproven = true;
    const restored = new SurveyState("survey");

    restoreSurveyStateFromSnapshot(restored, serializeSurveyState(saved), progress);

    expect(restored.responseId).toBe("other-run-response");
    expect(restored.responseOwnerUnproven).toBe(true);
  });

  test("a response ID saved without the marker stays proven", () => {
    const saved = new SurveyState("survey");
    saved.updateResponseId("own-response");
    const restored = new SurveyState("survey");

    restoreSurveyStateFromSnapshot(restored, serializeSurveyState(saved), progress);

    expect(restored.responseOwnerUnproven).toBe(false);
  });
});

describe("recoverResponseIdFromDisplay (ENG-6864)", () => {
  const lookupReturning = (result: unknown) =>
    ({ getResponseIdByDisplayId: vi.fn().mockResolvedValue(result) }) as never;

  test("saves the found response ID only to the progress of the display that looked it up", async () => {
    const persist = vi.fn().mockResolvedValue(undefined);

    await recoverResponseIdFromDisplay(
      new SurveyState("survey"),
      "display-1",
      lookupReturning({ ok: true, data: { responseId: "response-1" } }),
      persist
    );

    expect(persist).toHaveBeenCalledWith({ responseId: "response-1" }, { displayId: "display-1" });
  });

  test("clears the missing display only on the progress that still holds it", async () => {
    const persist = vi.fn().mockResolvedValue(undefined);

    await recoverResponseIdFromDisplay(
      new SurveyState("survey"),
      "display-1",
      lookupReturning({ ok: false, error: { status: 404 } }),
      persist
    );

    expect(persist).toHaveBeenCalledWith({ displayId: null }, { displayId: "display-1" });
  });
});
