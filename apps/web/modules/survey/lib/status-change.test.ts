import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import {
  getSurveyBadgeStatus,
  getSurveyStatusActionLabel,
  getSurveyStatusActions,
  getSurveyStatusToast,
} from "./status-change";

// Identity translator, so each case checks the key the toast or label reads.
const t = ((key: string) => key) as unknown as TFunction;

describe("getSurveyBadgeStatus", () => {
  test.each([
    ["draft", null, null, "draft"],
    ["inProgress", null, null, "active"],
    ["paused", null, null, "paused"],
    ["paused", new Date("2026-12-20"), null, "scheduled"],
    ["completed", null, null, "closed"],
    ["inProgress", null, new Date("2026-12-01"), "archived"],
    ["paused", new Date("2026-12-20"), new Date("2026-12-01"), "archived"],
  ] as const)(
    "names a %s survey (publish date %s, archived %s) %s",
    (status, publishOn, archivedAt, badge) => {
      expect(getSurveyBadgeStatus({ status, publishOn, archivedAt })).toBe(badge);
    }
  );
});

describe("getSurveyStatusActions", () => {
  test("offers Pause first on an active survey, with Close behind it", () => {
    expect(getSurveyStatusActions("inProgress")).toEqual([
      { action: "pause", to: "paused" },
      { action: "close", to: "completed" },
    ]);
  });

  test("offers Resume first on a paused survey, with Close behind it", () => {
    expect(getSurveyStatusActions("paused")).toEqual([
      { action: "resume", to: "inProgress" },
      { action: "close", to: "completed" },
    ]);
  });

  test("offers Reopen first on a closed survey, with Pause behind it so pausing takes one save", () => {
    expect(getSurveyStatusActions("completed")).toEqual([
      { action: "reopen", to: "inProgress" },
      { action: "pause", to: "paused" },
    ]);
  });

  test("offers nothing on a draft, which is published from the editor", () => {
    expect(getSurveyStatusActions("draft")).toEqual([]);
  });

  test.each([
    ["pause", "workspace.surveys.status_action_pause"],
    ["resume", "workspace.surveys.status_action_resume"],
    ["reopen", "workspace.surveys.status_action_reopen"],
    ["close", "workspace.surveys.status_action_close"],
  ] as const)("names %s with %s", (action, key) => {
    expect(getSurveyStatusActionLabel(action, t)).toBe(key);
  });
});

describe("getSurveyStatusToast", () => {
  test.each([
    ["inProgress", "paused", null, "workspace.surveys.status_toast_paused"],
    ["paused", "inProgress", null, "workspace.surveys.status_toast_resumed"],
    ["completed", "inProgress", null, "workspace.surveys.status_toast_reopened"],
    ["inProgress", "completed", null, "workspace.surveys.status_toast_closed"],
    ["paused", "completed", null, "workspace.surveys.status_toast_closed"],
    ["paused", "paused", new Date("2026-12-20"), "workspace.surveys.status_toast_scheduled"],
    ["completed", "paused", null, "workspace.surveys.status_toast_paused"],
  ] as const)("from %s to %s (publish date %s) says %s", (from, status, publishOn, key) => {
    expect(getSurveyStatusToast(from, { status, publishOn }, t)).toBe(key);
  });

  test("says nothing when the status did not change", () => {
    expect(getSurveyStatusToast("inProgress", { status: "inProgress", publishOn: null }, t)).toBeUndefined();
    expect(getSurveyStatusToast("paused", { status: "paused", publishOn: null }, t)).toBeUndefined();
  });
});
