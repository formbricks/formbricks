import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/*
 * An osv-scanner.toml entry hides an advisory from the OpenSSF Scorecard "Vulnerabilities" check for
 * good: nothing turns red when the reason behind it stops being true. These tests are that alarm. Each
 * one pins the fact an ignore rests on, so the change that breaks the fact has to revisit the ignore.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

// OSV-Scanner reads an osv-scanner.toml only for the lockfile in the same directory.
const IGNORE_FILES = [
  { config: "osv-scanner.toml", lockfile: "pnpm-lock.yaml" },
  { config: "docker/cube-image/osv-scanner.toml", lockfile: "docker/cube-image/package-lock.json" },
];

// The files hold nothing but comments and `[[IgnoredVulns]]` tables with string values, so two
// patterns read them and the repo needs no TOML parser.
const ignoredVulns = (file: string) =>
  read(file)
    .split("[[IgnoredVulns]]")
    .slice(1)
    .map((table) => ({
      id: /^id = "([^"]*)"$/m.exec(table)?.[1],
      reason: /^reason = "([^"]*)"$/m.exec(table)?.[1],
    }));

const ignoredIds = (file: string) => ignoredVulns(file).map((entry) => entry.id);

describe.each(IGNORE_FILES)("$config", ({ config, lockfile }) => {
  test("sits next to the lockfile it applies to", () => {
    expect(existsSync(path.join(root, lockfile))).toBe(true);
  });

  test("gives every ignore an advisory id and a written reason, once", () => {
    const entries = ignoredVulns(config);

    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.id).toMatch(/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/);
      expect(entry.reason?.length ?? 0, `${entry.id} needs a reason`).toBeGreaterThan(40);
    }
    expect(new Set(ignoredIds(config)).size).toBe(entries.length);
  });

  test("holds ignores by advisory id only, never a whole package", () => {
    const tables = read(config).match(/^\[\[?[^\]]+\]\]?$/gm) ?? [];

    expect(new Set(tables)).toEqual(new Set(["[[IgnoredVulns]]"]));
  });
});

describe("the xlsx ignores", () => {
  // SheetJS fixed GHSA-4r6h-8v6p-xvw6 in 0.19.3 and GHSA-5pgg-2g8v-p4x9 in 0.20.2, on its own CDN only.
  const LAST_FIX = "0.20.2";

  test("rest on a vendored SheetJS tarball at or above the last fix", () => {
    const { dependencies } = JSON.parse(read("apps/web/package.json"));
    const vendored = /^file:(vendor\/xlsx-(\d+\.\d+\.\d+)\.tgz)$/.exec(dependencies.xlsx);

    expect(ignoredIds("osv-scanner.toml")).toEqual(["GHSA-4r6h-8v6p-xvw6", "GHSA-5pgg-2g8v-p4x9"]);
    expect(vendored, "xlsx is no longer the vendored tarball: remove its ignores").not.toBeNull();

    const [, tarball, version] = vendored ?? [];
    const atOrAboveFix = version.localeCompare(LAST_FIX, undefined, { numeric: true }) >= 0;

    expect(atOrAboveFix, `xlsx ${version} is below ${LAST_FIX} and really is vulnerable`).toBe(true);
    // The comment names the tarball, so a version bump updates it.
    expect(read("osv-scanner.toml")).toContain(`apps/web/${tarball}`);
    expect(existsSync(path.join(root, "apps/web", tarball))).toBe(true);
  });
});

describe("the elliptic ignore", () => {
  const { packages } = JSON.parse(read("docker/cube-image/package-lock.json"));

  test("rests on elliptic 6.6.1, the version the advisory was assessed for", () => {
    expect(ignoredIds("docker/cube-image/osv-scanner.toml")).toEqual(["GHSA-848j-6mx2-7j84"]);
    // Gone from the lockfile: delete the ignore. Any other version: check whether it carries the fix
    // for GHSA-848j-6mx2-7j84, then delete the ignore or update it.
    expect(packages["node_modules/elliptic"]?.version).toBe("6.6.1");
  });

  test("rests on jwk-to-pem being the only package that pulls elliptic in", () => {
    type TEntry = Record<
      "dependencies" | "optionalDependencies" | "peerDependencies",
      Record<string, string>
    >;
    const dependents = Object.entries<Partial<TEntry>>(packages)
      .filter(
        ([, entry]) =>
          entry.dependencies?.elliptic ??
          entry.optionalDependencies?.elliptic ??
          entry.peerDependencies?.elliptic
      )
      .map(([name]) => name);

    expect(dependents).toEqual(["node_modules/jwk-to-pem"]);
  });

  test("rests on one copy of elliptic, installed under its own name", () => {
    // A nested copy can be another version, and an alias installs elliptic under a different path.
    const copies = Object.entries<{ name?: string }>(packages)
      .filter(([path, entry]) => path.endsWith("node_modules/elliptic") || entry.name === "elliptic")
      .map(([path]) => path);

    expect(copies).toEqual(["node_modules/elliptic"]);
  });
});
