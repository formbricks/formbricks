import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { type TStatusBadgeSubject, getStatusBadge } from "./status-badge";

// Identity translator, so each case checks the key the badge reads.
const t = ((key: string) => key) as unknown as TFunction;

describe("getStatusBadge", () => {
  test.each<[string, TStatusBadgeSubject, string, string]>([
    ["an active survey", { kind: "survey", status: "inProgress" }, "common.active", "success"],
    ["a paused survey", { kind: "survey", status: "paused" }, "common.paused", "warning"],
    [
      "a paused survey with a publish date",
      { kind: "survey", status: "paused", isScheduled: true },
      "common.scheduled",
      "gray",
    ],
    ["a closed survey", { kind: "survey", status: "completed" }, "common.closed", "gray"],
    ["a draft survey", { kind: "survey", status: "draft" }, "common.draft", "gray"],
    [
      "an archived survey, whatever its status",
      { kind: "survey", status: "inProgress", isArchived: true },
      "common.archived",
      "gray",
    ],
    ["an active creative", { kind: "creative", status: "active" }, "common.active", "success"],
    ["a scheduled creative", { kind: "creative", status: "scheduled" }, "common.scheduled", "gray"],
    ["a paused creative", { kind: "creative", status: "paused" }, "common.paused", "warning"],
    ["a closed creative", { kind: "creative", status: "closed" }, "common.closed", "gray"],
    ["a draft creative", { kind: "creative", status: "draft" }, "common.draft", "gray"],
    ["an archived creative", { kind: "creative", status: "archived" }, "common.archived", "gray"],
    ["an enabled workflow", { kind: "workflow", status: "enabled" }, "common.enabled", "success"],
    ["a disabled workflow", { kind: "workflow", status: "disabled" }, "common.disabled", "gray"],
    ["a draft workflow", { kind: "workflow", status: "draft" }, "common.draft", "gray"],
    ["an archived workflow", { kind: "workflow", status: "archived" }, "common.archived", "gray"],
    [
      "a complete response",
      { kind: "response", status: "complete" },
      "workspace.surveys.responses.status_complete",
      "success",
    ],
    [
      "a response not completed",
      { kind: "response", status: "notCompleted" },
      "workspace.surveys.responses.status_not_completed",
      "gray",
    ],
    [
      "a low quality response",
      { kind: "response", status: "lowQuality" },
      "workspace.surveys.responses.low_quality",
      "warning",
    ],
  ])("shows %s as %s in %s", (_name, subject, label, type) => {
    expect(getStatusBadge(subject, t)).toEqual({ label, type });
  });

  test("gives a survey and a creative in the same status the same badge", () => {
    expect(getStatusBadge({ kind: "survey", status: "paused" }, t)).toEqual(
      getStatusBadge({ kind: "creative", status: "paused" }, t)
    );
    expect(getStatusBadge({ kind: "survey", status: "inProgress" }, t)).toEqual(
      getStatusBadge({ kind: "creative", status: "active" }, t)
    );
  });
});
