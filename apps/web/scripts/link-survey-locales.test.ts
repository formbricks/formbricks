import { glob } from "glob";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { extractKeysFromContent } from "@formbricks/i18n-utils/extract-keys";
import {
  LINK_SURVEY_KEYS,
  LOCALES_DIR,
  buildLinkSurveyLocaleSubset,
  isLinkSurveyKey,
  writeLinkSurveyLocaleSubsets,
} from "./link-survey-locales.mjs";

const webRoot = fileURLToPath(new URL("..", import.meta.url));

/** The routes a link survey is served from; every `t()` key they use must be in the subset. */
const LINK_SURVEY_ROUTE_GLOBS = ["modules/survey/link/**/*.{ts,tsx}", "app/s/**/*.{ts,tsx}"];

const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;

const flatten = (node: Record<string, unknown>, prefix = ""): string[] =>
  Object.entries(node).flatMap(([segment, value]) => {
    const key = prefix ? `${prefix}.${segment}` : segment;
    return typeof value === "object" && value !== null
      ? flatten(value as Record<string, unknown>, key)
      : [key];
  });

/** `base` plus every key of `LINK_SURVEY_KEYS`, nested, each holding its own key as the message. */
const withNamedKeys = (base: Record<string, unknown>): Record<string, unknown> => {
  const messages = structuredClone(base);
  for (const key of LINK_SURVEY_KEYS) {
    const segments = key.split(".");
    let node = messages;
    for (const segment of segments.slice(0, -1)) {
      node[segment] ??= {};
      node = node[segment] as Record<string, unknown>;
    }
    node[segments.at(-1)!] = key;
  }
  return messages;
};

describe("link-survey locale subset", () => {
  test("covers every translation key the link-survey routes use", async () => {
    const files = await glob(LINK_SURVEY_ROUTE_GLOBS, {
      cwd: webRoot,
      ignore: ["**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts", "**/*.spec.tsx"],
      absolute: true,
    });
    expect(files.length).toBeGreaterThan(0);

    const outside = files.flatMap((file) =>
      extractKeysFromContent(readFileSync(file, "utf-8"))
        .filter((key) => !isLinkSurveyKey(key))
        .map((key) => `${path.relative(webRoot, file)}: ${key}`)
    );

    // Add each listed key to LINK_SURVEY_KEYS in scripts/link-survey-locales.mjs.
    expect(outside).toEqual([]);
  });

  test("every named key exists in the source locale", () => {
    const sourceKeys = new Set(flatten(readJson(path.join(LOCALES_DIR, "en-US.json"))));
    expect(LINK_SURVEY_KEYS.filter((key) => !sourceKeys.has(key))).toEqual([]);
  });

  test("keeps the s.* namespace and the named keys, nested like the locale file, and drops the rest", () => {
    const messages = withNamedKeys({
      s: { completed: "Completed", nested: { deep: "Deep" } },
      common: { save: "Save" },
      workspace: { surveys: { edit: { other: "x" } } },
      setup: { welcome: "Welcome" },
    });

    const subset = buildLinkSurveyLocaleSubset(messages);

    expect(subset).toMatchObject({
      s: { completed: "Completed", nested: { deep: "Deep" } },
      common: { back: "common.back" },
      workspace: { surveys: { edit: { company_logo: "workspace.surveys.edit.company_logo" } } },
    });
    expect(subset).not.toHaveProperty("setup");
    expect(subset).not.toHaveProperty(["common", "save"]);
    expect(subset).not.toHaveProperty(["workspace", "surveys", "edit", "other"]);
    expect(flatten(subset).sort((a, b) => a.localeCompare(b))).toEqual(
      ["s.completed", "s.nested.deep", ...LINK_SURVEY_KEYS].sort((a, b) => a.localeCompare(b))
    );
  });

  test("throws when a named key is missing from a locale", () => {
    expect(() => buildLinkSurveyLocaleSubset({ s: { completed: "Completed" } })).toThrow(
      /missing key\(s\) c\.link_expired,/
    );
  });

  test("treats a __proto__ segment as a plain key", () => {
    const messages = withNamedKeys(
      JSON.parse('{"s":{"__proto__":{"polluted":"yes"}}}') as Record<string, unknown>
    );

    const subset = buildLinkSurveyLocaleSubset(messages);

    expect(Object.keys(subset.s as object)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(subset.s)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("writeLinkSurveyLocaleSubsets", () => {
  let outDir: string | undefined;

  afterEach(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true });
    outDir = undefined;
  });

  test("writes one subset per locale file and leaves no stale file behind", () => {
    outDir = mkdtempSync(path.join(tmpdir(), "link-survey-locales-"));
    writeFileSync(path.join(outDir, "xx-XX.json"), "{}");

    const written = writeLinkSurveyLocaleSubsets(LOCALES_DIR, outDir);

    const localeFiles = readdirSync(LOCALES_DIR).filter((file) => file.endsWith(".json"));
    expect(readdirSync(outDir).sort((a, b) => a.localeCompare(b))).toEqual(
      localeFiles.sort((a, b) => a.localeCompare(b))
    );
    expect(written).toHaveLength(localeFiles.length);

    const source = readJson(path.join(LOCALES_DIR, "de-DE.json"));
    const subset = readJson(path.join(outDir, "de-DE.json"));
    expect(subset).toEqual(buildLinkSurveyLocaleSubset(source));
    expect(flatten(subset).length).toBeLessThan(flatten(source).length / 10);
  });

  test("keeps the previous output when a locale file is broken", () => {
    const localesDir = mkdtempSync(path.join(tmpdir(), "link-survey-src-"));
    outDir = mkdtempSync(path.join(tmpdir(), "link-survey-locales-"));
    writeFileSync(path.join(outDir, "en-US.json"), "{}");
    writeFileSync(path.join(localesDir, "en-US.json"), "{ not json");

    try {
      expect(() => writeLinkSurveyLocaleSubsets(localesDir, outDir)).toThrow(/en-US\.json/);
      expect(readdirSync(outDir)).toEqual(["en-US.json"]);
    } finally {
      rmSync(localesDir, { recursive: true, force: true });
    }
  });
});
