import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const VITEST = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
const CONFIG = join(import.meta.dirname, "__fixtures__/shared-workers/vitest.config.mts");
const FILES = 4;
const TESTS = 6;

// vitestRunner.ts leans on Vitest internals, so an upgrade can stop it without an error, and the unit tests
// would then affect each other only now and then.
test("files that share a worker each start clean", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [VITEST, "run", "--config", CONFIG], {
    env: { ...process.env, NO_COLOR: "1" },
  });

  expect(stdout).toMatch(new RegExp(`Tests\\s+${TESTS} passed`));
  const workers = new Set(stdout.match(/worker \d+/g));
  expect(workers.size).toBeGreaterThan(0);
  expect(workers.size).toBeLessThan(FILES);
}, 60_000);
