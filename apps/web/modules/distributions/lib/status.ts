import type { DistributionStatus } from "@formbricks/database/prisma";

export type TDistributionAction = "publish" | "pause" | "resume" | "archive" | "unarchive";

/** Each action's target and the statuses it may start from (spec "Data model", `DistributionStatus`). */
const MOVES: Record<TDistributionAction, { to: DistributionStatus; from: readonly DistributionStatus[] }> = {
  publish: { to: "active", from: ["draft"] },
  pause: { to: "paused", from: ["active"] },
  resume: { to: "active", from: ["paused"] },
  archive: { to: "archived", from: ["active", "paused"] },
  unarchive: { to: "paused", from: ["archived"] },
};

export type TDistributionMove =
  | { ok: true; to: DistributionStatus; changed: boolean }
  | { ok: false; reason: "invalid_state" | "survey_link" };

/**
 * Where an action takes a distribution. Repeating an action on a distribution already where it leads
 * changes nothing, so a retried call succeeds. Unarchive is the exception: its target, paused, is also
 * where a pause leads, so on a paused distribution it is refused rather than read as a repeat. The Survey
 * link is never archived (ADR 0110: every old link keeps a home).
 */
export const planDistributionMove = (
  distribution: { status: DistributionStatus; isSurveyLink: boolean },
  action: TDistributionAction
): TDistributionMove => {
  if (action === "archive" && distribution.isSurveyLink) return { ok: false, reason: "survey_link" };

  const move = MOVES[action];
  if (move.from.includes(distribution.status)) return { ok: true, to: move.to, changed: true };
  if (action !== "unarchive" && distribution.status === move.to) {
    return { ok: true, to: move.to, changed: false };
  }
  return { ok: false, reason: "invalid_state" };
};

/** The statuses an action may start from, for a conditional update that loses no race. */
export const getDistributionMoveSources = (action: TDistributionAction): readonly DistributionStatus[] =>
  MOVES[action].from;
