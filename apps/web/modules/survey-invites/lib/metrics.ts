import "server-only";
import { metrics } from "@opentelemetry/api";

const meter = metrics.getMeter("formbricks.survey_invite.link");

const lookupsTotal = meter.createCounter("formbricks_survey_invite_link_lookups_total", {
  description: "Survey invite links looked up by their token, by outcome and calling surface",
});

/** Which entry point looked the token up. */
export type TSurveyInviteLinkSurface =
  | "invite_page"
  | "invite_open"
  | "invite_restart"
  | "client_response"
  | "client_upload";

/**
 * One lookup of an invite token. Misses are what the metric is for (spec 5.1, "Guessing"): `/i/` has no rate
 * limit, so a rise in `unknown` is how an operator sees someone guessing. Only bounded values: never the
 * token, its hash or any ID, which belong in the log line if anywhere.
 */
export const recordSurveyInviteLinkLookup = (
  outcome: "found" | "malformed" | "unknown",
  surface: TSurveyInviteLinkSurface
): void => {
  try {
    lookupsTotal.add(1, { outcome, surface });
  } catch {
    // Telemetry must never change what a link does.
  }
};
