import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { UNTRACED_PACKAGES, isUntracedPackageFile } from "./untraced-packages.mjs";

describe("packages left out of the production image", () => {
  test.each([
    "node_modules/sprintf-js/package.json",
    "node_modules/.pnpm/sprintf-js@1.0.3/node_modules/sprintf-js/src/sprintf.js",
    "node_modules/.pnpm/mssql@11.0.1/node_modules/mssql/index.js",
    "apps/web/node_modules/tedious/lib/tedious.js",
  ])("leaves out %s", (file) => {
    expect(isUntracedPackageFile(file)).toBe(true);
  });

  test.each([
    "node_modules/typeorm/driver/sqlserver/SqlServerDriver.js",
    "node_modules/@opentelemetry/instrumentation-tedious/package.json",
    "node_modules/.pnpm/pg@8.16.0/node_modules/pg/lib/index.js",
    "apps/web/dist/api-server/index.mjs",
  ])("keeps %s", (file) => {
    expect(isUntracedPackageFile(file)).toBe(false);
  });

  test("the image verifier refuses the same packages", () => {
    // verify-runtime.mjs runs alone inside the image, so it names them itself.
    const verifier = readFileSync(join(import.meta.dirname, "../scripts/docker/verify-runtime.mjs"), "utf8");
    const named = /for \(const name of (\[[^\]]+\])\) \{\s+assert\.throws/.exec(verifier)?.[1];
    expect(JSON.parse(named ?? "[]")).toEqual(UNTRACED_PACKAGES);
  });
});
