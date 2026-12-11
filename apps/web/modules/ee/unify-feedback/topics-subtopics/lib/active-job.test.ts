import { describe, expect, test } from "vitest";
import { getActiveTopicJob, isTopicGenerationRunning } from "./active-job";

const idle = { hasTree: true, runGone: false, isStarting: false };

describe("isTopicGenerationRunning", () => {
  test("counts a queued or running Refresh or first generation", () => {
    for (const kind of ["refresh", "initial"] as const) {
      for (const state of ["queued", "running"] as const) {
        expect(isTopicGenerationRunning({ ...idle, job: { kind, state } })).toBe(true);
      }
    }
  });

  test("never counts incoming or weekly jobs, nor an ended Refresh", () => {
    expect(isTopicGenerationRunning({ ...idle, job: { kind: "incoming", state: "running" } })).toBe(false);
    expect(isTopicGenerationRunning({ ...idle, job: { kind: "weekly", state: "queued" } })).toBe(false);
    expect(isTopicGenerationRunning({ ...idle, job: { kind: "refresh", state: "completed" } })).toBe(false);
  });

  test("counts a first run that has no tree yet, unless the run is gone", () => {
    expect(isTopicGenerationRunning({ ...idle, hasTree: false, runStatus: "pending" })).toBe(true);
    expect(isTopicGenerationRunning({ ...idle, hasTree: false, runStatus: "running" })).toBe(true);
    expect(isTopicGenerationRunning({ ...idle, hasTree: false, runStatus: "running", runGone: true })).toBe(
      false
    );
    expect(isTopicGenerationRunning({ ...idle, hasTree: true, runStatus: "running" })).toBe(false);
  });
});

describe("getActiveTopicJob", () => {
  test("is nothing while nothing runs", () => {
    expect(getActiveTopicJob(idle)).toBeNull();
    expect(getActiveTopicJob({ ...idle, draftState: "ready" })).toBeNull();
  });

  test("names a running Refresh, and any other blocking run as the first generation", () => {
    expect(getActiveTopicJob({ ...idle, job: { kind: "refresh", state: "running" } })).toBe("refresh");
    expect(getActiveTopicJob({ ...idle, job: { kind: "initial", state: "queued" } })).toBe("initial");
    expect(getActiveTopicJob({ ...idle, hasTree: false, runStatus: "pending" })).toBe("initial");
  });

  test("a Refresh outranks a draft build, which outranks a request on its way", () => {
    expect(
      getActiveTopicJob({ ...idle, job: { kind: "refresh", state: "running" }, draftState: "building" })
    ).toBe("refresh");
    expect(getActiveTopicJob({ ...idle, draftState: "building", isStarting: true })).toBe("draft");
    expect(getActiveTopicJob({ ...idle, draftState: "applying" })).toBe("draft");
  });

  test("a request on its way is a Refresh with a tree, the first generation without one", () => {
    expect(getActiveTopicJob({ ...idle, isStarting: true })).toBe("refresh");
    expect(getActiveTopicJob({ ...idle, hasTree: false, isStarting: true })).toBe("initial");
  });
});
