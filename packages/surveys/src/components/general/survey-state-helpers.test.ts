import { describe, expect, test, vi } from "vitest";
import { ApiClient } from "@/lib/api-client";
import { serializeSurveyState } from "@/lib/response-payload";
import { SurveyState } from "@/lib/survey-state";
import { baseSurvey, makeProgress } from "./__fixtures__/survey-flow";
import { getProgressSnapshot } from "./survey-navigation-actions";
import {
  isFinishedProgress,
  recoverResponseIdFromDisplay,
  restoreSurveyStateFromSnapshot,
} from "./survey-state-helpers";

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

  test("a response ID saved by a renderer that did not track ownership stays unproven", () => {
    const saved = new SurveyState("survey");
    saved.updateResponseId("older-renderer-response");
    const { ownerTracked: _tracked, ...olderSnapshot } = serializeSurveyState(saved);
    const restored = new SurveyState("survey");

    restoreSurveyStateFromSnapshot(restored, olderSnapshot, progress);

    expect(restored.responseId).toBe("older-renderer-response");
    expect(restored.responseOwnerUnproven).toBe(true);
  });

  test("progress an older renderer saved with only a display keeps any ID recovered for it unproven", () => {
    const saved = new SurveyState("survey");
    saved.updateDisplayId("older-renderer-display");
    const { ownerTracked: _tracked, ...olderSnapshot } = serializeSurveyState(saved);
    const restored = new SurveyState("survey");

    restoreSurveyStateFromSnapshot(restored, olderSnapshot, progress);

    expect(restored.displayId).toBe("older-renderer-display");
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

describe("getProgressSnapshot (ENG-6864)", () => {
  test("saved progress records that its response ID's ownership was tracked, so a restore can release it", () => {
    const run = new SurveyState("survey");
    run.updateResponseId("own-response");
    const restored = new SurveyState("survey");

    restoreSurveyStateFromSnapshot(restored, getProgressSnapshot(run, "survey"), progress);

    expect(restored.responseId).toBe("own-response");
    expect(restored.responseOwnerUnproven).toBe(false);
  });
});

describe("recoverResponseIdFromDisplay (ENG-6864)", () => {
  type PersistSnapshot = Parameters<typeof recoverResponseIdFromDisplay>[3];

  const lookupReturning = (result: Awaited<ReturnType<ApiClient["getResponseIdByDisplayId"]>>) => {
    const client = new ApiClient({ appUrl: "http://localhost", workspaceId: "ws1" });
    vi.spyOn(client, "getResponseIdByDisplayId").mockResolvedValue(result);
    return client;
  };

  test("saves the found response ID only to the progress of the display that looked it up", async () => {
    const persist = vi.fn<PersistSnapshot>().mockResolvedValue(undefined);

    await recoverResponseIdFromDisplay(
      new SurveyState("survey"),
      "display-1",
      lookupReturning({ ok: true, data: { responseId: "response-1" } }),
      persist
    );

    expect(persist).toHaveBeenCalledWith({ responseId: "response-1" }, { displayId: "display-1" });
  });

  test("clears the missing display only on the progress that still holds it", async () => {
    const persist = vi.fn<PersistSnapshot>().mockResolvedValue(undefined);

    await recoverResponseIdFromDisplay(
      new SurveyState("survey"),
      "display-1",
      lookupReturning({ ok: false, error: { code: "not_found", message: "Display not found", status: 404 } }),
      persist
    );

    expect(persist).toHaveBeenCalledWith({ displayId: null }, { displayId: "display-1" });
  });
});

describe("isFinishedProgress", () => {
  test("only a boolean true marks a response as finished before an ending card", () => {
    const savedProgress = makeProgress();
    const { responseAcc } = savedProgress.surveyStateSnapshot;
    // A value read from IndexedDB can differ from the current response type.
    Object.assign(responseAcc, { finished: "false" });
    expect(isFinishedProgress(baseSurvey, savedProgress)).toBe(false);

    responseAcc.finished = true;
    expect(isFinishedProgress(baseSurvey, savedProgress)).toBe(true);
  });
});
