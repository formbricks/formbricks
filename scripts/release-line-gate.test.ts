import { afterEach, describe, expect, test, vi } from "vitest";
import {
  backportChildFor,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  isInVulnerableRange,
  loadReleaseLine,
  lockfileVersions,
  olderLineExposures,
  releaseBranchFor,
  releaseLineHold,
} from "./release-line-gate.mjs";

const lockfile = `overrides:
  cross-spawn@7: 7.1.2
  dompurify: 3.5.0

packages:

  '@scope/pkg@1.2.3':
    resolution: {integrity: sha512-a}

  cross-spawn@7.0.6:
    resolution: {integrity: sha512-b}

  cross-spawn-extra@7.0.1:
    resolution: {integrity: sha512-c}

  dompurify@3.5.0:
    resolution: {integrity: sha512-d}

snapshots:

  '@scope/pkg@1.2.3(react@19.0.0)':
    dependencies:
      cross-spawn: 7.0.6

  cross-spawn@7.0.6:
    dependencies:
      which: 2.0.2
`;

const alert = (overrides: Record<string, unknown> = {}) => ({
  number: 1005,
  state: "fixed",
  dependency: {
    scope: "runtime",
    manifest_path: "pnpm-lock.yaml",
    package: { name: "cross-spawn", ecosystem: "npm" },
  },
  security_vulnerability: {
    severity: "critical",
    vulnerable_version_range: ">= 7.0.0, < 7.1.0",
    first_patched_version: { identifier: "7.1.0" },
  },
  ...overrides,
});

const releaseLine = {
  branch: "release/6.2",
  tag: "6.2.7",
  lockfile,
  olderFailed: 0,
  older: [] as { branch: string; lockfile: string }[],
};
const olderLockfile = (version: string) => lockfile.replaceAll("7.0.6", version);
const withOlder = (...lines: [string, string][]) => ({
  ...releaseLine,
  older: lines.map(([branch, version]) => ({ branch, lockfile: olderLockfile(version) })),
});

describe("releaseBranchFor", () => {
  test("maps a stable tag to its release branch", () => {
    expect(releaseBranchFor("6.2.7")).toBe("release/6.2");
    expect(releaseBranchFor("v3.15.0")).toBe("release/3.15");
  });

  test("ignores prereleases and tags that are not SemVer", () => {
    expect(releaseBranchFor("6.2.4-rc.1")).toBeNull();
    expect(releaseBranchFor("nightly")).toBeNull();
    expect(releaseBranchFor(undefined)).toBeNull();
  });
});

describe("isInVulnerableRange", () => {
  test.each([
    ["7.0.6", ">= 7.0.0, < 7.1.0", true],
    ["7.1.0", ">= 7.0.0, < 7.1.0", false],
    ["6.0.6", ">= 7.0.0, < 7.1.0", false],
    ["3.4.17", "< 3.5.0", true],
    ["3.5.0", "< 3.5.0", false],
    ["3.5.0", "<= 3.5.0", true],
    ["3.5.0", "= 3.5.0", true],
    ["3.5.1", "> 3.5.0", true],
    // A prerelease of the patched version is still below it.
    ["3.5.0-rc.1", "< 3.5.0", true],
    ["10.2.0", "< 9.9.9", false],
  ])("%s in %s is %s", (version, range, expected) => {
    expect(isInVulnerableRange(version, range)).toBe(expected);
  });

  test("returns null when the range or version cannot be read", () => {
    expect(isInVulnerableRange("7.0.6", "~> 7.0")).toBeNull();
    expect(isInVulnerableRange("7.0.6", "")).toBeNull();
    expect(isInVulnerableRange("latest", "< 7.1.0")).toBeNull();
  });

  test("does not order two different prereleases of one release", () => {
    expect(isInVulnerableRange("15.0.0-canary.3", "< 15.0.0-canary.177")).toBeNull();
    expect(isInVulnerableRange("2.0.0-rc.1", "= 2.0.0-rc.1")).toBe(true);
  });
});

describe("lockfileVersions", () => {
  test("reads every resolved version once, without the override key or a longer package name", () => {
    expect(lockfileVersions(lockfile, "cross-spawn")).toEqual(["7.0.6"]);
  });

  test("reads scoped packages and drops pnpm's peer suffix", () => {
    expect(lockfileVersions(lockfile, "@scope/pkg")).toEqual(["1.2.3"]);
  });

  test("ignores keys above the packages section, even with a full version", () => {
    const withOverride = lockfile.replace("  dompurify: 3.5.0", "  effect@3.20.0: 3.22.1");
    expect(lockfileVersions(withOverride, "effect")).toEqual([]);
    expect(lockfileVersions("overrides:\n  effect@3.20.0: 3.22.1\n", "effect")).toEqual([]);
  });

  test("returns nothing for a package the lockfile does not resolve", () => {
    expect(lockfileVersions(lockfile, "effect")).toEqual([]);
  });
});

describe("releaseLineHold", () => {
  test("holds a fixed critical runtime alert the release branch still resolves", () => {
    expect(releaseLineHold(alert(), releaseLine)).toEqual({
      branch: "release/6.2",
      tag: "6.2.7",
      pkg: "cross-spawn",
      versions: ["7.0.6"],
      ranges: [{ range: ">= 7.0.0, < 7.1.0", patched: "7.1.0" }],
    });
  });

  test.each([
    "apps/web/package.json",
    "package.json",
    "packages/surveys/package.json",
    "docker/package.json",
  ])("holds a direct dependency that Dependabot reports against %s", (manifest_path) => {
    const direct = alert({
      dependency: { scope: "runtime", manifest_path, package: { name: "cross-spawn", ecosystem: "npm" } },
    });
    expect(releaseLineHold(direct, releaseLine)?.versions).toEqual(["7.0.6"]);
  });

  test.each(["docker/cube-image/package.json", "docker/cube-image/package-lock.json"])(
    "does not gate %s, which resolves through its own lockfile",
    (manifest_path) => {
      const other = alert({
        dependency: { scope: "runtime", manifest_path, package: { name: "cross-spawn", ecosystem: "npm" } },
      });
      expect(releaseLineHold(other, releaseLine)).toBeNull();
    }
  );

  test("releases the hold once the branch resolves a patched version", () => {
    const patched = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };
    expect(releaseLineHold(alert(), patched)).toBeNull();
  });

  test("holds on another range of the same advisory than the one main matched", () => {
    const otherMajor = alert({
      security_vulnerability: {
        severity: "high",
        vulnerable_version_range: ">= 8.0.0, < 8.0.2",
        first_patched_version: { identifier: "8.0.2" },
      },
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 8.0.0, < 8.0.2",
            first_patched_version: { identifier: "8.0.2" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 7.1.0",
            first_patched_version: { identifier: "7.1.0" },
          },
          { package: { name: "other", ecosystem: "npm" }, vulnerable_version_range: "< 99.0.0" },
        ],
      },
    });
    expect(releaseLineHold(otherMajor, releaseLine)).toMatchObject({
      versions: ["7.0.6"],
      ranges: [{ range: ">= 7.0.0, < 7.1.0", patched: "7.1.0" }],
    });
    expect(
      releaseLineHold(
        alert({
          security_vulnerability: { severity: "high", vulnerable_version_range: ">= 8.0.0, < 8.0.2" },
        }),
        releaseLine
      )
    ).toBeNull();
  });

  test("holds when the advisory range cannot be read", () => {
    const unreadable = alert({
      security_vulnerability: { severity: "high", vulnerable_version_range: "~> 7.0" },
    });
    expect(releaseLineHold(unreadable, releaseLine)?.versions).toEqual(["7.0.6"]);
  });

  test.each([
    ["the gate is off", alert(), null],
    ["the alert was dismissed", alert({ state: "dismissed" }), releaseLine],
    [
      "the severity is medium",
      alert({ security_vulnerability: { severity: "medium", vulnerable_version_range: "< 7.1.0" } }),
      releaseLine,
    ],
    [
      "the dependency is development scope",
      alert({
        dependency: {
          scope: "development",
          manifest_path: "pnpm-lock.yaml",
          package: { name: "cross-spawn", ecosystem: "npm" },
        },
      }),
      releaseLine,
    ],
    [
      "the ecosystem is not npm",
      alert({
        dependency: {
          scope: "runtime",
          manifest_path: "pnpm-lock.yaml",
          package: { name: "cross-spawn", ecosystem: "pip" },
        },
      }),
      releaseLine,
    ],
    [
      "the manifest is another lockfile",
      alert({
        dependency: {
          scope: "runtime",
          manifest_path: "docker/cube-image/package-lock.json",
          package: { name: "cross-spawn", ecosystem: "npm" },
        },
      }),
      releaseLine,
    ],
  ])("does not hold when %s", (_name, input, line) => {
    expect(releaseLineHold(input, line)).toBeNull();
  });
});

describe("backport sub-ticket", () => {
  test("names the backport label and title after the branch", () => {
    expect(backportLabelFor("release/6.2")).toBe("backport-6.2");
    expect(backportTitleFor("release/6.2", "cross-spawn")).toBe("Backport to release/6.2: cross-spawn");
  });

  test("the description names the parent, the branch, the versions, the range and the upstream severity", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const body = backportDescription(alert(), hold, {
      identifier: "ENG-1005",
      url: "https://linear.app/formbricks/issue/ENG-1005",
    });
    expect(body).toContain(
      "[ENG-1005](https://linear.app/formbricks/issue/ENG-1005): the Dependabot alert is fixed on `main`"
    );
    expect(body).toContain("`release/6.2` (latest release 6.2.7)");
    expect(body).toContain("`cross-spawn`");
    expect(body).toContain("`7.0.6`");
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).toContain("**Upstream severity:** critical");
    expect(body).toContain("hygiene backport");
  });

  test("the description names the advisory range that matches the release version, not main's range", () => {
    const otherMajor = alert({
      security_vulnerability: {
        severity: "high",
        vulnerable_version_range: ">= 8.0.0, < 8.0.2",
        first_patched_version: { identifier: "8.0.2" },
      },
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 8.0.0, < 8.0.2",
            first_patched_version: { identifier: "8.0.2" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 7.1.0",
            first_patched_version: { identifier: "7.1.0" },
          },
        ],
      },
    });
    const hold = releaseLineHold(otherMajor, releaseLine);
    const body = backportDescription(otherMajor, hold, { identifier: "ENG-1005", url: "u" });
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).not.toContain("8.0.2");
  });

  test("an advisory range without its own patched version shows none, not main's patched version", () => {
    const other = alert({
      security_vulnerability: {
        severity: "high",
        vulnerable_version_range: ">= 8.0.0, < 8.0.2",
        first_patched_version: { identifier: "8.0.2" },
      },
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 8.0.0, < 8.0.2",
            first_patched_version: { identifier: "8.0.2" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 8.0.0",
          },
        ],
      },
    });
    const hold = releaseLineHold(other, releaseLine);
    const body = backportDescription(other, hold, { identifier: "ENG-1005", url: "u" });
    expect(body).toContain("`>= 7.0.0, < 8.0.0` (patched in none)");
    expect(body).not.toContain("8.0.2");
  });

  test("the description lists every matching range when more than one applies", () => {
    const multi = alert({
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 7.1.0",
            first_patched_version: { identifier: "7.1.0" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 6.0.0, < 8.0.0",
            first_patched_version: { identifier: "8.0.0" },
          },
        ],
      },
    });
    const hold = releaseLineHold(multi, releaseLine);
    const body = backportDescription(multi, hold, { identifier: "ENG-1005", url: "u" });
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).toContain("`>= 6.0.0, < 8.0.0` (patched in 8.0.0)");
  });

  test("olderLineExposures names every older line still in range and none that are clean", () => {
    const line = withOlder(["release/6.1", "7.0.6"], ["release/6.0", "7.1.2"]);
    expect(olderLineExposures(alert(), line)).toEqual([
      { branch: "release/6.1", pkg: "cross-spawn", versions: ["7.0.6"] },
    ]);
    expect(olderLineExposures(alert({ state: "dismissed" }), line)).toEqual([]);
    expect(olderLineExposures(alert(), null)).toEqual([]);
  });

  test("the description names older supported lines still in range as information only", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const body = backportDescription(alert(), hold, { identifier: "ENG-1005", url: "u" }, [
      { branch: "release/6.1", pkg: "cross-spawn", versions: ["7.0.6"] },
    ]);
    expect(body).toContain("Still in range on older supported lines (information only; no label):");
    expect(body).toContain("`release/6.1` (`7.0.6`)");
    expect(body).toContain("security owner's call");
  });

  const child = (overrides: Record<string, unknown> = {}) => ({
    id: "child-id",
    identifier: "ENG-2000",
    title: "Backport to release/6.2: cross-spawn",
    state: { id: "s", name: "Todo", type: "unstarted" },
    labels: { nodes: [] as { name: string }[] },
    ...overrides,
  });

  test("finds a backport child by label or title, preferring an open one", () => {
    const closed = child({
      id: "closed",
      state: { id: "c", name: "Done", type: "completed" },
      labels: { nodes: [{ name: "backport-6.2" }] },
    });
    const open = child({
      id: "open",
      title: "Renamed in triage",
      labels: { nodes: [{ name: "backport-6.2" }] },
    });
    expect(backportChildFor([closed, open], "release/6.2")?.id).toBe("open");
    expect(backportChildFor([closed], "release/6.2")?.id).toBe("closed");
    expect(backportChildFor([child()], "release/6.2")?.id).toBe("child-id");
  });

  test("does not take another line's child, including release/6.10 for release/6.1", () => {
    const other = child({
      title: "Backport to release/6.10: cross-spawn",
      labels: { nodes: [{ name: "backport-6.10" }] },
    });
    expect(backportChildFor([other], "release/6.1")).toBeNull();
    expect(backportChildFor([], "release/6.2")).toBeNull();
    expect(backportChildFor(undefined, "release/6.2")).toBeNull();
  });
});

describe("loadReleaseLine with the network stubbed", () => {
  afterEach(() => vi.unstubAllGlobals());

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  test("loadReleaseLine reads the lockfile of the latest release's branch", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("/contents/") ? new Response(lockfile) : json({ tag_name: "6.2.7" })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadReleaseLine("formbricks/formbricks", "token")).resolves.toEqual(releaseLine);
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://api.github.com/repos/formbricks/formbricks/contents/pnpm-lock.yaml?ref=release%2F6.2"
    );
  });

  test("loadReleaseLine turns the gate off without a token or a release branch; a 404 on the latest release fails", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadReleaseLine("formbricks/ee", undefined)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 404))
    );
    // A 404 on the latest release is a token that cannot read the repository: it fails, it does not
    // switch the gate off.
    await expect(loadReleaseLine("formbricks/ee", "token")).rejects.toThrow("GitHub API 404");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/releases/latest") ? json({ tag_name: "1.4.0" }) : json({}, 404)
      )
    );
    await expect(loadReleaseLine("formbricks/ee", "token")).resolves.toBeNull();
  });

  test("loadReleaseLine fails when the release branch exists without the lockfile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.includes("/contents/") ? json({}, 404) : json({ tag_name: "6.2.7" })))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("GitHub API 404");
  });

  test("loadReleaseLine fails loudly on an API error instead of closing tickets unchecked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 500))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("GitHub API 500");
  });

  test("loadReleaseLine reads the older branches, skips a missing one, and drops the deployed one", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/releases/latest")) return json({ tag_name: "6.2.7" });
      if (url.endsWith("/branches/release%2F6.0")) return json({}, 404);
      if (url.includes("/branches/")) return json({});
      return new Response(lockfile);
    });
    vi.stubGlobal("fetch", fetchMock);

    const line = await loadReleaseLine("formbricks/formbricks", "token", [
      "release/6.2",
      "release/6.1",
      "release/6.0",
    ]);

    expect(line?.older.map((o: { branch: string }) => o.branch)).toEqual(["release/6.1"]);
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls.filter((u) => u.includes("/contents/"))).toHaveLength(2);
  });

  test("an error reading an older branch is counted and does not stop the deployed line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/releases/latest")) return json({ tag_name: "6.2.7" });
        if (url.endsWith("/branches/release%2F6.1")) return json({}, 502);
        return url.includes("/branches/") ? json({}) : new Response(lockfile);
      })
    );

    const line = await loadReleaseLine("formbricks/formbricks", "token", ["release/6.1", "release/6.0"]);

    expect(line?.olderFailed).toBe(1);
    expect(line?.older.map((o: { branch: string }) => o.branch)).toEqual(["release/6.0"]);
    expect(line?.branch).toBe("release/6.2");
    error.mockRestore();
  });
});
