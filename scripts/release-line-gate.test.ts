import { afterEach, describe, expect, test, vi } from "vitest";
import { alert, lockfile, releaseLine } from "./dependabot-to-linear.fixtures";
import {
  BACKPORT_TITLE_STEM,
  backportAlertRefs,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  isBackportFor,
  isInVulnerableRange,
  loadReleaseLine,
  lockfileVersions,
  mergedHold,
  releaseBranchFor,
  releaseLineGroups,
  releaseLineHold,
} from "./release-line-gate.mjs";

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

  test("holds when GitHub cannot tell the scope", () => {
    const unknown = alert({
      dependency: {
        scope: null,
        manifest_path: "pnpm-lock.yaml",
        package: { name: "cross-spawn", ecosystem: "npm" },
      },
    });
    expect(releaseLineHold(unknown, releaseLine)?.versions).toEqual(["7.0.6"]);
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

describe("releaseLineGroups", () => {
  const tar = (overrides: Record<string, unknown> = {}) =>
    alert({
      dependency: { ...alert().dependency, package: { name: "dompurify", ecosystem: "npm" } },
      ...overrides,
    });

  test("groups the checked alerts by package, most severe first, then lowest number", () => {
    const high = { severity: "high", vulnerable_version_range: "< 7.0.7" };
    const groups = releaseLineGroups(
      [
        alert({ number: 1003, security_vulnerability: high }),
        alert({ number: 1002 }),
        alert({ number: 1001 }),
        tar({
          number: 1004,
          security_vulnerability: { severity: "high", vulnerable_version_range: "< 3.0.0" },
        }),
        alert({ number: 1006, state: "dismissed" }),
        alert({ number: 1007, security_vulnerability: { severity: "medium" } }),
      ],
      releaseLine
    );

    expect([...groups.keys()]).toEqual(["cross-spawn", "dompurify"]);
    expect(groups.get("cross-spawn")?.holds.map(({ alert: held }) => held.number)).toEqual([
      1001, 1002, 1003,
    ]);
    expect(groups.get("dompurify")).toEqual({
      pkg: "dompurify",
      branch: "release/6.2",
      alerts: ["#1004"],
      holds: [],
    });
    expect(groups.get("cross-spawn")?.alerts).toEqual(["#1003", "#1002", "#1001"]);
  });

  test("keys a group's alerts by the repository's alert reference", () => {
    const groups = releaseLineGroups([alert()], releaseLine, (number: number) => `js#${number}`);
    expect(groups.get("cross-spawn")?.alerts).toEqual(["js#1005"]);
  });

  test("is empty when the gate is off", () => {
    expect(releaseLineGroups([alert()], null).size).toBe(0);
  });

  test("merges the holds' versions and ranges without duplicates", () => {
    const hold = (versions: string[], range: string) => ({
      alert: alert(),
      hold: {
        branch: "release/6.2",
        tag: "6.2.7",
        pkg: "cross-spawn",
        versions,
        ranges: [{ range, patched: "x" }],
      },
    });
    expect(
      mergedHold([
        hold(["7.0.6"], "< 7.1.0"),
        hold(["7.0.6", "7.0.5"], "< 7.0.7"),
        hold(["7.0.5"], "< 7.1.0"),
      ])
    ).toEqual({
      branch: "release/6.2",
      tag: "6.2.7",
      pkg: "cross-spawn",
      versions: ["7.0.6", "7.0.5"],
      ranges: [
        { range: "< 7.1.0", patched: "x" },
        { range: "< 7.0.7", patched: "x" },
      ],
    });
  });
});

describe("backport sub-ticket", () => {
  test("names the backport label and title after the branch", () => {
    expect(backportLabelFor("release/6.2")).toBe("backport-6.2");
    expect(backportTitleFor("release/6.2", "cross-spawn")).toBe("Backport to release/6.2: cross-spawn");
  });

  test("another repository's backport names it before the line, and the two never match each other", () => {
    const js = { title: backportTitleFor("release/5.3", "[Dependabot js#7] ws", "js") };
    const formbricks = { title: backportTitleFor("release/5.3", "[Dependabot #7] ws") };

    expect(js.title).toBe("Backport to js release/5.3: [Dependabot js#7] ws");
    expect(isBackportFor(js, "release/5.3", "js")).toBe(true);
    expect(isBackportFor(js, "release/5.3")).toBe(false);
    expect(isBackportFor(formbricks, "release/5.3", "js")).toBe(false);
    expect(isBackportFor(formbricks, "release/5.3")).toBe(true);
    expect(BACKPORT_TITLE_STEM).toSatisfy(
      (stem: string) => js.title.startsWith(stem) && formbricks.title.startsWith(stem)
    );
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

  test("the description lists every alert when one sub-ticket covers several", () => {
    const hold = { branch: "release/6.2", tag: "6.2.7", pkg: "cross-spawn", versions: ["7.0.6"], ranges: [] };
    const body = backportDescription(
      alert(),
      { ...hold, ranges: [{ range: "< 7.1.0", patched: "7.1.0" }] },
      null,
      { alertRefs: ["#1001", "#1005"] }
    );
    expect(body).toContain("Hygiene backport for the Dependabot ticket:");
    expect(body).toContain("- **Dependabot alerts:** #1001, #1005");
    const single = backportDescription(
      alert(),
      { ...hold, ranges: [{ range: "< 7.1.0", patched: "7.1.0" }] },
      null
    );
    expect(single).toContain("- **Dependabot alerts:** #1005");
    expect(backportAlertRefs({ description: body })).toEqual(["#1001", "#1005"]);
    expect(backportAlertRefs({ description: single })).toEqual(["#1005"]);
  });

  test("backportAlertRefs reads nothing from a description without the alerts line", () => {
    expect(backportAlertRefs({ description: "- **Package:** `tar`\n- **Still resolved:** 7.4.3" })).toEqual(
      []
    );
    expect(backportAlertRefs({ description: undefined })).toEqual([]);
    const note = "- **Dependabot alerts:** #1005 (see ENG-7862, fixed in 6.2.11)";
    expect(backportAlertRefs({ description: note })).toEqual(["#1005"]);
  });

  test("backportAlertRefs also reads the alerts the parent title names", () => {
    expect(
      backportAlertRefs({ title: "Backport to release/6.2: [Dependabot #1005] cross-spawn — ReDoS" })
    ).toEqual(["#1005"]);
    expect(
      backportAlertRefs({
        title: "Backport to release/6.2: [Dependabot #1025, #1026] ws — DoS",
        description: "- **Dependabot alerts:** #1025",
      })
    ).toEqual(["#1025", "#1026"]);
  });

  test("backportAlertRefs keeps the repository in a reference, so js#3 is not #3", () => {
    expect(
      backportAlertRefs({
        title: "Backport to release/5.3: [Dependabot js#3] tar — traversal",
        description: "- **Dependabot alerts:** js#3, js#14",
      })
    ).toEqual(["js#3", "js#14"]);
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
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://api.github.com/repos/formbricks/formbricks/contents/pnpm-lock.yaml?ref=release%2F6.2"
    );
  });

  test("loadReleaseLine fails for a tag that is not SemVer or a missing release branch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ tag_name: "nightly" }))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("not a SemVer tag");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/releases/latest") ? json({ tag_name: "1.4.0" }) : json({}, 404)
      )
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("no release/1.4 branch");
  });

  test("loadReleaseLine fails without a token, before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadReleaseLine("formbricks/formbricks", undefined)).rejects.toThrow(
      "GITHUB_TOKEN is not set"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("loadReleaseLine fails when the latest release cannot be read, 404 included", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 404))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("GitHub API 404");
  });

  test("loadReleaseLine fails when the release branch exists without the lockfile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.includes("/contents/") ? json({}, 404) : json({ tag_name: "6.2.7" })))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("GitHub API 404");
  });

  test("loadReleaseLine fails on a lockfile it cannot read instead of calling the line clean", async () => {
    const serve = (body: string) =>
      vi.fn(async (url: string) =>
        url.includes("/contents/") ? new Response(body) : json({ tag_name: "6.2.7" })
      );
    const v6 = "lockfileVersion: '6.0'\n\npackages:\n\n  /tar@7.5.21:\n    resolution: {}\n";
    const noPackages = "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n";
    for (const body of [v6, noPackages, ""]) {
      vi.stubGlobal("fetch", serve(body));
      await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow(
        "pnpm-lock.yaml on release/6.2 is not a pnpm 9 lockfile with a packages section"
      );
    }
  });

  test("loadReleaseLine fails loudly on an API error instead of closing tickets unchecked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 500))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("GitHub API 500");
  });
});
