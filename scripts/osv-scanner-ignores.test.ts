import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// osv-scanner.toml hides two xlsx advisories from the OpenSSF Scorecard for good, because the vendored
// SheetJS tarball already carries their fixes. Nothing else turns red when that stops being true.

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

// SheetJS fixed GHSA-4r6h-8v6p-xvw6 in 0.19.3 and GHSA-5pgg-2g8v-p4x9 in 0.20.2, on its own CDN only.
const LAST_FIX = "0.20.2";

test("osv-scanner.toml ignores only the two xlsx advisories", () => {
  const config = read("osv-scanner.toml");
  const ids = [...config.matchAll(/^id = "([^"]*)"$/gm)].map(([, id]) => id);

  expect(ids).toEqual(["GHSA-4r6h-8v6p-xvw6", "GHSA-5pgg-2g8v-p4x9"]);
  // Every table is one of those two, so an entry the id pattern cannot read still fails here.
  expect(config.match(/^[ \t]*\[.*$/gm)).toEqual(["[[IgnoredVulns]]", "[[IgnoredVulns]]"]);
});

test("xlsx is the vendored SheetJS tarball, at or above the last fix", () => {
  const { dependencies } = JSON.parse(read("apps/web/package.json")) as {
    dependencies: Record<string, string>;
  };
  const vendored = /^file:(vendor\/xlsx-(\d+\.\d+\.\d+)\.tgz)$/.exec(dependencies.xlsx);

  expect(vendored, "xlsx is no longer the vendored tarball: remove its ignores").not.toBeNull();

  const [, tarball, version] = vendored ?? [];
  const atOrAboveFix = version.localeCompare(LAST_FIX, undefined, { numeric: true }) >= 0;

  expect(atOrAboveFix, `xlsx ${version} is below ${LAST_FIX} and really is vulnerable`).toBe(true);
  expect(existsSync(path.join(root, "apps/web", tarball))).toBe(true);
});
