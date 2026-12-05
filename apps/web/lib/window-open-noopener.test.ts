import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { FIXTURE_DIR_PREFIX } from "@formbricks/config-oxlint/fixture-dirs";

// Unlike `<a target="_blank">`, `window.open()` does not imply `noopener`: the opened page gets a live
// `window.opener` handle and can navigate this tab to any URL (reverse tabnabbing). Every call in the app
// therefore passes `noopener` in its features argument. The rule is structural, so it checks the source
// rather than one rendered component.

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "..");

const SKIPPED_DIRS = new Set(["node_modules", ".next", "dist", "coverage", "public", "playwright"]);

const listSourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      // Lint tests write and delete `oxlint-fixtures-*` directories here mid-run (ENG-7802).
      return SKIPPED_DIRS.has(entry.name) || entry.name.startsWith(FIXTURE_DIR_PREFIX)
        ? []
        : listSourceFiles(path.join(dir, entry.name));
    }
    return /\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts") &&
      !/\.test\.tsx?$/.test(entry.name)
      ? [path.join(dir, entry.name)]
      : [];
  });

// Every shape `isWindowOpen` accepts contains this, line breaks and optional chaining included.
const MENTIONS_WINDOW_OPEN = /\bwindow\s*\??\.\s*open\b/;

// `window.open(…)` and `globalThis.window.open(…)`.
const isWindowOpen = (node: ts.CallExpression): boolean => {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "open") return false;
  const target = callee.expression;
  if (ts.isIdentifier(target)) return target.text === "window";
  return (
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "window" &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "globalThis"
  );
};

const passesNoopener = (node: ts.CallExpression): boolean => {
  const features = node.arguments[2];
  return (
    features !== undefined &&
    (ts.isStringLiteral(features) || ts.isNoSubstitutionTemplateLiteral(features)) &&
    /(^|,)\s*noopener(\s*=\s*(yes|1|true))?\s*(,|$)/i.test(features.text)
  );
};

type TWindowOpenCall = { location: string; noopener: boolean };

const findWindowOpenCalls = (fileName: string, source: string): TWindowOpenCall[] => {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const calls: TWindowOpenCall[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isWindowOpen(node)) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      calls.push({ location: `${fileName}:${line + 1}`, noopener: passesNoopener(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls;
};

// Collected at module load, as `use-server-exports.test.ts` does, so the file walk doesn't count against
// the per-test timeout under coverage. Only files that mention the call are parsed.
const appWindowOpenCalls = listSourceFiles(webRoot).flatMap((file) => {
  const source = fs.readFileSync(file, "utf8");
  return MENTIONS_WINDOW_OPEN.test(source) ? findWindowOpenCalls(path.relative(webRoot, file), source) : [];
});

describe("window.open noopener", () => {
  test("recognises the call shapes it guards and the features strings that satisfy it", () => {
    const calls = findWindowOpenCalls(
      "fixture.tsx",
      [
        `window.open(url, "_blank");`,
        `globalThis.window.open(url, "_blank");`,
        `window.open(url, "_blank", "noreferrer");`,
        `window.open(url, "_blank", "noopener,noreferrer");`,
        `globalThis.window.open(url, "_blank", "noopener");`,
        "window.open(url, `share`, `width=1,noopener=yes,noreferrer=yes`);",
        `dialog.open(url);`,
      ].join("\n")
    );

    expect(calls.map((call) => call.noopener)).toEqual([false, false, false, true, true, true]);
  });

  test("every window.open call in apps/web passes noopener", () => {
    const calls = appWindowOpenCalls;

    // The scan has to see the app's real call sites, or an empty result would pass vacuously.
    expect(calls.length).toBeGreaterThan(5);
    expect(calls.filter((call) => !call.noopener).map((call) => call.location)).toEqual([]);
  });
});
