import { describe, expect, test } from "vitest";
import { baseSurvey, makeProgress } from "./__fixtures__/survey-flow";
import { isFinishedProgress } from "./survey-state-helpers";

describe("isFinishedProgress", () => {
  test("only a boolean true marks a response as finished before an ending card", () => {
    const progress = makeProgress();
    const { responseAcc } = progress.surveyStateSnapshot;
    // A value read from IndexedDB can differ from the current response type.
    Object.assign(responseAcc, { finished: "false" });
    expect(isFinishedProgress(baseSurvey, progress)).toBe(false);

    responseAcc.finished = true;
    expect(isFinishedProgress(baseSurvey, progress)).toBe(true);
  });
});
