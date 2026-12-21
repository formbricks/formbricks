#!/usr/bin/env node
// Compares the committed v2 OpenAPI spec with the freshly generated document.
// Used by `pnpm api:v2:check` (part of `pnpm lint`) to fail when the spec is stale.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 1-based line number of the first difference, matching `diff`-style reporting. */
const firstDifferenceLine = (committed, generated) => {
  const left = committed.split("\n");
  const right = generated.split("\n");
  const index = left.findIndex((line, i) => line !== right[i]);
  return (index === -1 ? Math.min(left.length, right.length) : index) + 1;
};

/** Compares the committed spec with generated YAML; returns `{ upToDate, firstDifferenceLine }`. */
export const compareSpecs = (committed, generated) => {
  if (committed === generated) {
    return { upToDate: true };
  }
  return { upToDate: false, firstDifferenceLine: firstDifferenceLine(committed, generated) };
};

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../../..");
const scriptPath = realpathSync(fileURLToPath(import.meta.url));

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === scriptPath) {
  const [committedPath, generatedPath] = process.argv.slice(2);
  if (!committedPath || !generatedPath || process.argv.length > 4) {
    console.error("Usage: node check-spec.mjs <committedSpec> <generatedSpec>");
    process.exit(2);
  }

  let committed = "";
  try {
    committed = readFileSync(committedPath, "utf8");
  } catch {
    committed = "";
  }
  const generated = readFileSync(generatedPath, "utf8");
  const displayPath = relative(repoRoot, resolve(committedPath));
  const result = compareSpecs(committed, generated);
  if (!result.upToDate) {
    console.error(
      `✗ ${displayPath} is out of sync with the generated v2 OpenAPI spec (first difference at line ${result.firstDifferenceLine}).\n` +
        "  Run `pnpm generate-api-specs` and commit the result."
    );
    process.exit(1);
  }
  console.log(`✓ ${displayPath} is in sync with the v2 OpenAPI generator.`);
}
