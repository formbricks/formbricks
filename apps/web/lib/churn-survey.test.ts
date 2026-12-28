import { createStorage } from "./__mocks__/session-storage";
import { describe, expect, test, vi } from "vitest";
import {
  CHURN_SURVEY_PENDING_KEY,
  SUBSCRIPTION_CANCELLED_EVENT,
  consumeChurnSurveyMarker,
  getFreeDowngradeChurnSignal,
  markChurnSurveyPending,
  trackSubscriptionCancelled,
} from "./churn-survey";

describe("getFreeDowngradeChurnSignal", () => {
  test("a scheduled downgrade to Free tracks right away", () => {
    expect(getFreeDowngradeChurnSignal("free", "scheduled")).toBe("track-now");
    expect(getFreeDowngradeChurnSignal("free", undefined)).toBe("track-now");
  });

  test("an immediate (trial) downgrade to Free defers the event across the reload", () => {
    expect(getFreeDowngradeChurnSignal("free", "immediate")).toBe("defer-until-reload");
  });

  test("a change to any other plan is not a churn signal", () => {
    expect(getFreeDowngradeChurnSignal("pro", "immediate")).toBe("none");
    expect(getFreeDowngradeChurnSignal("scale", "scheduled")).toBe("none");
  });
});

describe("trackSubscriptionCancelled", () => {
  test("sends subscription_cancelled", () => {
    const track = vi.fn().mockResolvedValue(undefined);
    void trackSubscriptionCancelled(track);
    expect(track).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_CANCELLED_EVENT);
  });

  test("swallows a rejected delivery instead of leaving an unhandled rejection", async () => {
    const track = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(trackSubscriptionCancelled(track)).resolves.toBeUndefined();
  });
});

describe("markChurnSurveyPending", () => {
  test("stores the acting user's id under the marker key", () => {
    const storage = createStorage();
    markChurnSurveyPending(storage, "user-1");
    expect(storage.getItem(CHURN_SURVEY_PENDING_KEY)).toBe("user-1");
  });

  test("is a no-op without storage", () => {
    expect(() => markChurnSurveyPending(undefined, "user-1")).not.toThrow();
  });
});

describe("consumeChurnSurveyMarker", () => {
  test("sends the event once for the marked user and clears the marker", async () => {
    const storage = createStorage({ [CHURN_SURVEY_PENDING_KEY]: "user-1" });
    const track = vi.fn().mockResolvedValue(undefined);

    await consumeChurnSurveyMarker({ storage, userId: "user-1", track });
    await consumeChurnSurveyMarker({ storage, userId: "user-1", track });

    expect(track).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION_CANCELLED_EVENT);
    expect(storage.getItem(CHURN_SURVEY_PENDING_KEY)).toBeNull();
  });

  test("does nothing when there is no marker", async () => {
    const track = vi.fn();
    await consumeChurnSurveyMarker({ storage: createStorage(), userId: "user-1", track });
    expect(track).not.toHaveBeenCalled();
  });

  test("leaves another user's marker alone after a logout/login in the same tab", async () => {
    const storage = createStorage({ [CHURN_SURVEY_PENDING_KEY]: "user-1" });
    const track = vi.fn();

    await consumeChurnSurveyMarker({ storage, userId: "user-2", track });

    expect(track).not.toHaveBeenCalled();
    expect(storage.getItem(CHURN_SURVEY_PENDING_KEY)).toBe("user-1");
  });

  test("a second run while the first is in flight does not send the event again", async () => {
    const storage = createStorage({ [CHURN_SURVEY_PENDING_KEY]: "user-1" });
    let release: () => void = () => undefined;
    const track = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));

    const first = consumeChurnSurveyMarker({ storage, userId: "user-1", track });
    await consumeChurnSurveyMarker({ storage, userId: "user-1", track });
    release();
    await first;

    expect(track).toHaveBeenCalledTimes(1);
    expect(storage.getItem(CHURN_SURVEY_PENDING_KEY)).toBeNull();
  });

  test("does not retry: the marker is gone once the event is handed to the SDK, even if tracking rejects", async () => {
    const storage = createStorage({ [CHURN_SURVEY_PENDING_KEY]: "user-1" });
    const track = vi.fn().mockRejectedValue(new Error("offline"));

    await expect(consumeChurnSurveyMarker({ storage, userId: "user-1", track })).rejects.toThrow("offline");

    expect(storage.getItem(CHURN_SURVEY_PENDING_KEY)).toBeNull();
  });

  test("keeps a newer cancellation that is marked while the event is being sent", async () => {
    const storage = createStorage({ [CHURN_SURVEY_PENDING_KEY]: "user-1" });
    const track = vi.fn(() => {
      storage.setItem(CHURN_SURVEY_PENDING_KEY, "user-2");
      return Promise.resolve();
    });

    await consumeChurnSurveyMarker({ storage, userId: "user-1", track });

    expect(storage.getItem(CHURN_SURVEY_PENDING_KEY)).toBe("user-2");
  });

  test("is a no-op without storage", async () => {
    const track = vi.fn();
    await consumeChurnSurveyMarker({ storage: undefined, userId: "user-1", track });
    expect(track).not.toHaveBeenCalled();
  });
});
