import { writeLinkSurveyLocaleSubsets } from "./scripts/link-survey-locales.mjs";

/**
 * Runs once before the unit suite. The link-survey locale subsets are gitignored build output
 * (`scripts/link-survey-locales.mjs`, ENG-8007) that `pnpm dev` and `pnpm build` generate first; a test
 * run must not depend on either having run, so it generates them too.
 */
export default function setup(): void {
  writeLinkSurveyLocaleSubsets();
}
