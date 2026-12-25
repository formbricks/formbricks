import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Link-survey locale subsets (ENG-8007, part 1 of ENG-3376).
 *
 * A link survey renders a few dozen translation keys, but loading `locales/<lang>.json` hands it all of
 * them (~86 kB gzipped). This script writes, per locale, a file holding only the keys the link-survey
 * screens use, so the link survey can load that instead (wired in by ENG-8008).
 *
 * `locales/*.json` stays the only source: the subsets are derived at build time into a gitignored folder
 * outside `locales/`, so Lingo.dev's bucket (`i18n.json`), `pnpm i18n` and `i18n:validate` see nothing
 * new. `pnpm dev` and `pnpm build` run it first, so local runs, CI and the Docker build all have them.
 *
 * Plain Node ESM with no dependencies, so it runs before anything else is built.
 */

const webRoot = fileURLToPath(new URL("..", import.meta.url));

export const LOCALES_DIR = path.join(webRoot, "locales");
export const LINK_SURVEY_LOCALES_DIR = path.join(webRoot, "lingodotdev", "link-survey-locales");

/** Namespaces the link survey owns outright: every key under them is in the subset. */
export const LINK_SURVEY_KEY_PREFIXES = ["s."];

/**
 * Keys outside those namespaces that the link-survey routes (`modules/survey/link/**`, `app/s/**`, `app/preview/**`) use,
 * including the shared client components they render (`modules/ui/**`). `link-survey-locales.test.ts`
 * fails when one of them calls `t()` with a key missing here.
 */
export const LINK_SURVEY_KEYS = [
  "c.link_expired",
  "c.link_expired_description",
  "c.link_expired_heading",
  "common.add_logo",
  "common.back",
  "common.digit_number_of_total",
  "common.imprint",
  "common.no_background_image_found",
  "common.offline_all_responses_synced",
  "common.offline_syncing_responses",
  "common.offline_you_are_offline",
  "common.on",
  "common.photo_by",
  "common.privacy",
  "common.reload_page",
  "common.report_survey",
  "common.restart",
  "common.something_went_wrong",
  "common.something_went_wrong_please_try_again",
  "common.survey_scheduled",
  "common.terms_of_service",
  "common.try_again",
  "workspace.look.appearance_dark",
  "workspace.look.appearance_light",
  "workspace.surveys.edit.company_logo",
  "workspace.surveys.edit.desktop_preview",
  "workspace.surveys.edit.hide_preview",
  "workspace.surveys.edit.mobile_preview",
  "workspace.surveys.edit.your_web_app",
];

const linkSurveyKeys = new Set(LINK_SURVEY_KEYS);

/**
 * Whether a dotted translation key belongs in the link-survey subset.
 * @param {string} key
 * @returns {boolean}
 */
export function isLinkSurveyKey(key) {
  return linkSurveyKeys.has(key) || LINK_SURVEY_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The link-survey subset of one locale's messages, nested the same way as the locale file. Throws when a
 * key named in `LINK_SURVEY_KEYS` is missing, so a renamed or removed key fails the build instead of
 * silently falling back at runtime.
 * @param {Record<string, unknown>} messages a parsed `locales/<lang>.json`
 * @returns {Record<string, unknown>}
 */
export function buildLinkSurveyLocaleSubset(messages) {
  const found = new Set();

  /**
   * @param {Record<string, unknown>} node
   * @param {string} prefix
   * @returns {Record<string, unknown> | undefined}
   */
  const pick = (node, prefix) => {
    /** @type {Record<string, unknown> | undefined} */
    let picked;
    for (const [segment, value] of Object.entries(node)) {
      const key = prefix ? `${prefix}.${segment}` : segment;
      let kept;
      if (isPlainObject(value)) {
        kept = pick(value, key);
      } else if (isLinkSurveyKey(key)) {
        kept = value;
        found.add(key);
      }
      if (kept !== undefined) {
        picked ??= {};
        // defineProperty, not assignment: a segment named `__proto__` stays a plain entry.
        Object.defineProperty(picked, segment, {
          value: kept,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return picked;
  };

  const subset = pick(messages, "") ?? {};
  const missing = LINK_SURVEY_KEYS.filter((key) => !found.has(key));
  if (missing.length > 0) {
    throw new Error(`Link-survey locale subset: missing key(s) ${missing.join(", ")}`);
  }
  return subset;
}

/**
 * Write the link-survey subset of every `<lang>.json` in `localesDir` to `outDir`, removing any other
 * file there so a removed locale leaves no stale file.
 *
 * Never destructive to a reader: `pnpm dev`, `pnpm build` and the unit suite may regenerate the folder
 * while another process imports from it. An unchanged file is left alone, and a changed one is written
 * beside it and renamed into place, so a reader sees the old file or the new one, never a gap.
 * @param {string} [localesDir]
 * @param {string} [outDir]
 * @returns {string[]} the locales written
 */
export function writeLinkSurveyLocaleSubsets(localesDir = LOCALES_DIR, outDir = LINK_SURVEY_LOCALES_DIR) {
  const locales = readdirSync(localesDir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort((a, b) => a.localeCompare(b));
  if (locales.length === 0) throw new Error(`Link-survey locale subset: no locale files in ${localesDir}`);

  // Build every subset before touching the folder, so a bad locale leaves the previous output intact.
  const subsets = locales.map((locale) => {
    const file = path.join(localesDir, `${locale}.json`);
    try {
      return buildLinkSurveyLocaleSubset(JSON.parse(readFileSync(file, "utf-8")));
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  });

  mkdirSync(outDir, { recursive: true });
  locales.forEach((locale, index) => {
    const file = path.join(outDir, `${locale}.json`);
    const content = `${JSON.stringify(subsets[index])}\n`;
    if (existsSync(file) && readFileSync(file, "utf-8") === content) return;
    const staging = `${file}.${process.pid.toString()}.tmp`;
    writeFileSync(staging, content);
    renameSync(staging, file);
  });
  const wanted = new Set(locales.map((locale) => `${locale}.json`));
  for (const file of readdirSync(outDir)) {
    // Another run's staging file is its own to rename; only finished files that no locale owns go.
    if (!wanted.has(file) && file.endsWith(".json")) rmSync(path.join(outDir, file), { force: true });
  }
  return locales;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const locales = writeLinkSurveyLocaleSubsets();
  console.log(
    `Link-survey locale subsets: ${locales.length.toString()} written to ${path.relative(webRoot, LINK_SURVEY_LOCALES_DIR)}`
  );
}
