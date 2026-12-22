import type { ErrorEvent } from "@sentry/nextjs";
import * as Sentry from "@sentry/nextjs";
import { CSP_BROWSER_STATE_KEY } from "@/lib/csp/browser-state";
import {
  type TCspViolationReport,
  isExtensionViolation,
  isPublicSurveyPage,
  toCspViolationReport,
} from "@/lib/csp/violation-report";
import { NEXT_BASE_PATH } from "@/lib/env-client";

/**
 * Reports one page load may send per disposition, so a page that violates in a loop cannot use up the Sentry
 * quota, and what is only reported cannot crowd out what was blocked.
 */
export const MAX_REPORTS_PER_PAGE_LOAD = 5;
/** Share of public survey page loads that report. Anyone can open those pages, any number of times. */
export const SURVEY_PAGE_SAMPLE_RATE = 0.1;

const ROUTE_TAG = "csp.route";

const sendReport = (report: TCspViolationReport): void => {
  const { directive, disposition, blocked, sink, source, route } = report;
  Sentry.captureEvent({
    message: `CSP ${disposition === "report" ? "would block" : "blocked"} ${sink ?? blocked} (${directive})`,
    level: "warning",
    fingerprint: ["csp-violation", disposition, directive, blocked, sink ?? ""],
    tags: { "csp.directive": directive, "csp.disposition": disposition, [ROUTE_TAG]: route },
    extra: { blocked, sink, source },
  });
};

/**
 * Sends the page's CSP violations to Sentry: each distinct one once, up to the cap of its disposition.
 * Takes over the queue the bootstrap script filled before this bundle ran.
 */
export const startCspViolationReporting = (): void => {
  const state = window[CSP_BROWSER_STATE_KEY];
  if (!state) return;

  const { queue } = state;
  state.queue = [];

  // Sampling, not security: it only decides how many page loads report.
  const isSampled =
    !isPublicSurveyPage(window.location.pathname, NEXT_BASE_PATH) || Math.random() < SURVEY_PAGE_SAMPLE_RATE; // NOSONAR(typescript:S2245)
  if (!isSampled) {
    state.report = () => undefined;
    return;
  }

  const seen = { enforce: new Set<string>(), report: new Set<string>() };
  state.report = (event) => {
    const sent = seen[event.disposition];
    if (sent.size >= MAX_REPORTS_PER_PAGE_LOAD || isExtensionViolation(event)) return;
    const report = toCspViolationReport(event, window.location, NEXT_BASE_PATH);
    const key = [report.directive, report.blocked, report.sink].join("|");
    if (sent.has(key)) return;
    sent.add(key);
    sendReport(report);
  };
  queue.forEach(state.report);
};

/**
 * `beforeSend` step for a violation's event. The SDK adds the page URL and path, the referrer and the
 * navigation breadcrumbs to every event, and here those can hold reset, invite and contact-link tokens.
 */
export const stripPageUrls = (event: ErrorEvent): ErrorEvent => {
  const route = event.tags?.[ROUTE_TAG];
  if (typeof route !== "string") return event;
  const userAgent = event.request?.headers?.["User-Agent"];
  return {
    ...event,
    breadcrumbs: undefined,
    transaction: route,
    request: userAgent ? { headers: { "User-Agent": userAgent } } : undefined,
  };
};
