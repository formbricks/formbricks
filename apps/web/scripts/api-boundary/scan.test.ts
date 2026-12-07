import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { FIXTURE_DIR_PREFIX } from "@formbricks/config-oxlint/fixture-dirs";
import { WEB_ROOT, countServerActions, listClientActionImporters } from "./scan";

/*
 * Lint regression tests (`lib/env-access.test.ts`, via `lintFixtures`) write a throwaway
 * `oxlint-fixtures-*` directory into apps/web and delete it while other suites run. A scan that walks
 * into it can read a path that is gone a moment later and fail the API boundary guard (ENG-7802), or
 * count a fixture's code as app code. The scan leaves such directories alone.
 */
describe("the source scan", () => {
  let fixtureDir: string;

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(WEB_ROOT, FIXTURE_DIR_PREFIX));
    writeFileSync(
      join(fixtureDir, "actions.ts"),
      '"use server";\n\nexport async function fixtureAction() {\n  return 1;\n}\n'
    );
    writeFileSync(
      join(fixtureDir, "client.tsx"),
      '"use client";\n\nimport { fixtureAction } from "./actions";\n\nexport const Client = () => fixtureAction;\n'
    );
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  const insideFixture = (file: string) => file.startsWith(`${basename(fixtureDir)}/`);

  test("skips oxlint fixture directories when counting server actions", () => {
    expect([...countServerActions().actionsByFile.keys()].filter(insideFixture)).toEqual([]);
  });

  test("skips oxlint fixture directories when listing client action importers", () => {
    expect(listClientActionImporters().filter(insideFixture)).toEqual([]);
  });
});
