import { describe, expect, test } from "vitest";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState } from "@/lib/survey-state";
import { restoreSurveyStateFromSnapshot } from "./survey-state-helpers";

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
