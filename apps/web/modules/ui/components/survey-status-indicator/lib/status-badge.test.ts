import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { type TStatusBadgeStatus, getStatusBadge } from "./status-badge";

// Identity translator, so each case checks the key the badge reads.
const t = ((key: string) => key) as unknown as TFunction;

describe("getStatusBadge", () => {
  test("rejects an unknown badge status", () => {
    expect(() => getStatusBadge("retired" as TStatusBadgeStatus, t)).toThrow("Unhandled status badge status");
  });

  test.each<[TStatusBadgeStatus, string, string]>([
    ["active", "common.active", "success"],
    ["scheduled", "common.scheduled", "gray"],
    ["paused", "common.paused", "warning"],
    ["closed", "common.closed", "gray"],
    ["draft", "common.draft", "gray"],
    ["archived", "common.archived", "gray"],
    ["enabled", "common.enabled", "success"],
    ["disabled", "common.disabled", "gray"],
    ["complete", "workspace.surveys.responses.status_complete", "success"],
    ["notCompleted", "workspace.surveys.responses.status_not_completed", "gray"],
    ["lowQuality", "workspace.surveys.responses.low_quality", "warning"],
    ["inviteCreated", "common.created", "gray"],
    ["inviteOpened", "common.opened", "warning"],
    ["inviteStarted", "common.started", "warning"],
    ["inviteCompleted", "common.completed", "success"],
    ["inviteExpired", "common.expired", "gray"],
    ["inviteRevoked", "common.revoked", "error"],
  ])("shows %s as %s in %s", (status, label, type) => {
    expect(getStatusBadge(status, t)).toEqual({ label, type });
  });
});
