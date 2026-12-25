import { glob } from "glob";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { extractKeysFromContent, stripComments } from "@formbricks/i18n-utils/extract-keys";
import {
  LINK_SURVEY_KEYS,
  LOCALES_DIR,
  buildLinkSurveyLocaleSubset,
  isLinkSurveyKey,
  writeLinkSurveyLocaleSubsets,
} from "./link-survey-locales.mjs";

const webRoot = fileURLToPath(new URL("..", import.meta.url));

/** The routes a link survey is served from; every `t()` key they use must be in the subset. */
const LINK_SURVEY_ROUTE_GLOBS = [
  "modules/survey/link/**/*.{ts,tsx}",
  "app/s/**/*.{ts,tsx}",
  "app/preview/**/*.{ts,tsx}",
];

const TEST_FILE = /\.(?:test|spec)\.tsx?$/;

// `import … from "x"`, `export … from "x"` and `import("x")`; enough to follow the app's own modules.
const IMPORT_SPECIFIER =
  /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
/** Whether the module opens with the `"use client"` directive, after comments at most. */
const isClientModule = (source: string): boolean =>
  /^["']use client["']/.test(stripComments(source).trimStart());
const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

/** The app source file an `@/` or relative import points at, or `undefined` for a package import. */
const resolveAppImport = (specifier: string, fromFile: string): string | undefined => {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(webRoot, specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(fromFile), specifier);
  else return undefined;
  return RESOLVE_SUFFIXES.map((suffix) => base + suffix).find(
    (candidate) => existsSync(candidate) && statSync(candidate).isFile() && !TEST_FILE.test(candidate)
  );
};

/**
 * Every client module the link-survey routes render, following `@/` and relative imports out of the
 * route folders (shared components such as `modules/ui/**` included). A module is client code when it
 * says `"use client"` or a client module imports it: those are the modules that translate with the
 * browser's i18next instance, which the subset will feed. Server modules translate on the server with
 * the full locale, so they need no subset key.
 */
const collectLinkSurveyClientModules = (entries: string[]): Set<string> => {
  const visited = new Map<string, boolean>(); // file -> reached as client code
  const queue = entries.map((file) => ({ file, inClient: false }));
  while (queue.length > 0) {
    const { file, inClient } = queue.pop()!;
    const source = readFileSync(file, "utf-8");
    const isClient = inClient || isClientModule(source);
    const reached = visited.get(file);
    if (reached === true || (reached === false && !isClient)) continue;
    visited.set(file, isClient);
    for (const match of source.matchAll(IMPORT_SPECIFIER)) {
      const imported = resolveAppImport(match[1] ?? match[2], file);
      if (imported) queue.push({ file: imported, inClient: isClient });
    }
  }
  return new Set([...visited].filter(([, isClient]) => isClient).map(([file]) => file));
};

/** `file: key` for every translation key in `files` that the subset lacks. */
const keysOutsideSubset = (files: Iterable<string>): string[] =>
  [...files].flatMap((file) =>
    extractKeysFromContent(readFileSync(file, "utf-8"))
      .filter((key) => !isLinkSurveyKey(key))
      .map((key) => `${path.relative(webRoot, file)}: ${key}`)
  );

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
  const routeFiles = () =>
    glob(LINK_SURVEY_ROUTE_GLOBS, {
      cwd: webRoot,
      ignore: ["**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts", "**/*.spec.tsx"],
      absolute: true,
    });

  // On failure, add each listed key to LINK_SURVEY_KEYS in scripts/link-survey-locales.mjs.
  test("covers every translation key the link-survey routes use", async () => {
    const files = await routeFiles();
    expect(files.length).toBeGreaterThan(0);

    expect(keysOutsideSubset(files)).toEqual([]);
  });

  test("covers every translation key in the client components the link-survey routes render", async () => {
    const clientModules = collectLinkSurveyClientModules(await routeFiles());
    // The walk must leave the route folders, or a shared component's keys go unchecked.
    expect([...clientModules].map((file) => path.relative(webRoot, file))).toEqual(
      expect.arrayContaining(["modules/ui/components/media-background/index.tsx"])
    );

    expect(keysOutsideSubset(clientModules)).toEqual([]);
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

  // `pnpm dev`, `pnpm build` and the unit suite all regenerate the folder, sometimes at once: a run must
  // never leave it empty or a file half-written while another process imports from it.
  test("leaves an unchanged subset file in place and replaces a changed one whole", () => {
    outDir = mkdtempSync(path.join(tmpdir(), "link-survey-locales-"));
    writeLinkSurveyLocaleSubsets(LOCALES_DIR, outDir);
    const unchanged = statSync(path.join(outDir, "de-DE.json"));
    writeFileSync(path.join(outDir, "fr-FR.json"), "{}");
    const changed = statSync(path.join(outDir, "fr-FR.json"));

    writeLinkSurveyLocaleSubsets(LOCALES_DIR, outDir);

    expect(statSync(path.join(outDir, "de-DE.json")).ino).toBe(unchanged.ino);
    expect(statSync(path.join(outDir, "de-DE.json")).mtimeMs).toBe(unchanged.mtimeMs);
    // Renamed into place rather than truncated and rewritten, so a reader sees the old file or the new.
    expect(statSync(path.join(outDir, "fr-FR.json")).ino).not.toBe(changed.ino);
    expect(readJson(path.join(outDir, "fr-FR.json"))).toEqual(
      buildLinkSurveyLocaleSubset(readJson(path.join(LOCALES_DIR, "fr-FR.json")))
    );
    expect(readdirSync(outDir).every((file) => file.endsWith(".json"))).toBe(true);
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
