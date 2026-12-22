import AxeBuilder from "@axe-core/playwright";
import { type Page, expect } from "@playwright/test";
import { logger } from "@formbricks/logger";

// Only WCAG 2.1 / 2.2 A + AA conformance tags fail the build. These are the levels
// we commit to for the survey surface. Each spec version's A and AA tags are listed
// separately because axe tags rules with exactly one of them (e.g. `wcag22a` rules
// are NOT also tagged `wcag22aa`).
const FAIL_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

// Everything else axe can emit is informational here: opinionated best-practice
// rules, experimental checks, and other standards (ACT, US Section 508, EN 301 549)
// that overlap with — but are not — our WCAG 2.1/2.2 AA commitment. We still RUN
// them and log any findings as warnings so regressions are visible, but they do not
// fail the build.
const WARN_TAGS = ["best-practice", "experimental", "ACT", "section508", "EN-301-549"];

/**
 * Documented allowlist — the ONLY violations we knowingly tolerate. Each entry is a
 * specific, justified, third-party or known-issue item; keep this minimal. Anything
 * not listed here that violates a FAIL_TAG rule is a real regression and fails the
 * build. A finding is suppressed only when its rule id matches AND at least one
 * failing-node target matches one of the `targets` substrings, so the allowlist
 * cannot accidentally hide unrelated violations of the same rule.
 */
interface AllowlistEntry {
  ruleId: string;
  targets: string[];
  justification: string;
}

// Currently empty: every violation the suite found was fixed at the source instead
// (file-upload dropzone restructure, branding contrast), and the Cal.com third-party
// iframe needs no entry because it never renders — the answered-states walk blocks the
// embed origin and asserts the container stayed empty, so only our own wrapper is
// graded. Add entries only for justified wontfixes.
const ALLOWLIST: AllowlistEntry[] = [];

export type ViolationRow = {
  variant: string;
  card: string;
  id: string;
  impact: string;
  help: string;
  target: string;
  helpUrl: string;
};

const isAllowlisted = (ruleId: string, target: string): boolean =>
  ALLOWLIST.some(
    (entry) =>
      entry.ruleId === ruleId &&
      entry.targets.some((needle) => target.toLowerCase().includes(needle.toLowerCase()))
  );

/**
 * Runs axe ONCE against the current page state over the union of fail + warn tags,
 * then partitions each violation by whether it carries a WCAG AA (FAIL_TAGS) tag.
 * AA violations are collected into `failSink` (minus allowlisted nodes); everything
 * else is logged as a warning only. A single `analyze()` is used because axe shares
 * one instance per page and cannot run concurrently.
 */
export const scan = async (
  page: Page,
  variant: string,
  card: string,
  failSink: ViolationRow[]
): Promise<void> => {
  const results = await new AxeBuilder({ page }).withTags([...FAIL_TAGS, ...WARN_TAGS]).analyze();

  for (const v of results.violations) {
    const isFailTag = v.tags.some((tag) => FAIL_TAGS.includes(tag));

    if (!isFailTag) {
      logger.warn(
        `[a11y warn][${variant}][${card}] ${v.id} (${v.impact ?? "n/a"}) — ${v.help} · ${v.nodes.length} node(s) · ${v.helpUrl}`
      );
      continue;
    }

    for (const node of v.nodes) {
      const target = node.target.join(" ");
      if (isAllowlisted(v.id, target)) {
        logger.warn(`[a11y allowlisted][${variant}][${card}] ${v.id} — ${target}`);
        continue;
      }
      failSink.push({
        variant,
        card,
        id: v.id,
        impact: v.impact ?? "unknown",
        help: v.help,
        target,
        helpUrl: v.helpUrl,
      });
    }
  }
};

export const reportAndAssert = (variant: string, failSink: ViolationRow[]): void => {
  if (failSink.length > 0) {
    logger.error(`\n=== ${failSink.length} WCAG AA violation(s) for variant "${variant}" ===`);
    // eslint-disable-next-line no-console -- surfaces the full violation table in the test log
    console.table(failSink);
  }
  expect(
    failSink,
    `WCAG 2.1/2.2 AA violations found for variant "${variant}" — see the table logged above`
  ).toEqual([]);
};
