import { formatDateForDisplay } from "@/lib/utils/datetime";
import type { TFeatureAccess } from "@/modules/entitlements/lib/feature-access-types";

/**
 * Survey Follow-ups are deprecated in favour of Workflows, which cover the same
 * `response completed → send email` automation through a workspace-level surface
 * (`packages/workflows` documents the 1:1 field parity of the two send-email configs).
 *
 * Nothing is removed yet: this module only decides who still gets shown the editor tab, so the
 * migration debt stops growing while everyone who relies on the feature keeps it.
 */

/** Announced removal date, ISO-8601 so the stored value stays non-localized. */
export const SURVEY_FOLLOW_UPS_SUNSET_DATE = new Date("2026-12-01T00:00:00.000Z");

/**
 * The sunset date as the announcement means it: a calendar day, not an instant.
 *
 * `formatDateForDisplay` builds an `Intl.DateTimeFormat` with no `timeZone`, so it renders in the
 * viewer's own zone — and midnight UTC on 1 December is still 30 November anywhere west of it. Left
 * alone, a reader in New York would be told follow-ups stop working on "Nov 30, 2026" while the docs
 * and the deprecation announcement both say 1 December. Locale still controls the formatting; only
 * the represented calendar day is pinned, which is exactly the split CODING_STANDARDS.md asks for.
 *
 * Formatting lives here rather than at the call site so a second consumer of the date cannot
 * reintroduce the shift by forgetting the zone.
 */
export const formatSurveyFollowUpsSunsetDate = (locale: string): string =>
  formatDateForDisplay(SURVEY_FOLLOW_UPS_SUNSET_DATE, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** Docs page that explains the replacement. */
export { WORKFLOWS_DOCS_URL } from "@/modules/ee/workflows/lib/docs";

export interface FollowUpsTabVisibilityInput {
  /** Follow-ups persisted on the survey — deliberately the server count, see below. */
  followUpCount: number;
  isSurveyFollowUpsAllowed: boolean;
  isWorkflowsAllowed: boolean;
  /** The organization's follow-ups access; "upsell" while they are for sale (ADR 0096). */
  followUpsAccess: TFeatureAccess;
}

/**
 * Whether the survey editor still offers the Follow-ups tab.
 *
 * A survey that already has follow-ups always keeps the tab: they are live automation and their
 * owner has to be able to read, fix and eventually migrate them. That holds even when the
 * entitlement has since lapsed (a Cloud trial or a downgrade), because hiding the tab there would
 * hide automation the survey still carries.
 *
 * With no follow-ups yet, the tab survives only where Workflows cannot replace it — self-hosted
 * without an enterprise license being the case that matters, since follow-ups are free there
 * (`getSurveyFollowUpsPermission`) while Workflows are licensed. Taking the feature away from that
 * deployment would leave it with no path forward at all, so it keeps the tab until the packaging
 * question is settled.
 *
 * While follow-ups are for sale (Cloud Free, or a Cloud Pro trial, which excludes them), the tab shows
 * their upsell, existing follow-ups or not: Pro is the way to them.
 *
 * Everyone else — Workflows available, or follow-ups Hidden — no longer sees it. That is what stops
 * new follow-ups being created.
 *
 * Callers pass the *persisted* count rather than the editor's working copy on purpose: the working
 * copy soft-deletes with a `deleted` flag, so counting it would pull the tab out from under someone
 * who just deleted their last follow-up and has not saved yet.
 */
export const shouldShowFollowUpsTab = ({
  followUpCount,
  isSurveyFollowUpsAllowed,
  isWorkflowsAllowed,
  followUpsAccess,
}: FollowUpsTabVisibilityInput): boolean => {
  if (followUpCount > 0 || followUpsAccess === "upsell") {
    return true;
  }

  return isSurveyFollowUpsAllowed && !isWorkflowsAllowed;
};
