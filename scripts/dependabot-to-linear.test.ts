import { afterEach, describe, expect, test, vi } from "vitest";
import {
  backportLabelFor,
  closeResolvedAlert,
  holdComment,
  isInVulnerableRange,
  loadReleaseLine,
  lockfileVersions,
  releaseBranchFor,
  releaseLineHold,
} from "./dependabot-to-linear.mjs";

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

const releaseLine = { branch: "release/6.2", tag: "6.2.7", lockfile };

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
});

describe("lockfileVersions", () => {
  test("reads every resolved version once, without the override key or a longer package name", () => {
    expect(lockfileVersions(lockfile, "cross-spawn")).toEqual(["7.0.6"]);
  });

  test("reads scoped packages and drops pnpm's peer suffix", () => {
    expect(lockfileVersions(lockfile, "@scope/pkg")).toEqual(["1.2.3"]);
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
    });
  });

  test("releases the hold once the branch resolves a patched version", () => {
    const patched = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };
    expect(releaseLineHold(alert(), patched)).toBeNull();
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

describe("hold marker", () => {
  test("names the backport label after the branch", () => {
    expect(backportLabelFor("release/6.2")).toBe("backport-6.2");
  });

  test("the comment names the branch, the versions, the range and the upstream severity", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const body = holdComment(alert(), hold);
    expect(body).toContain("`release/6.2` (latest release 6.2.7)");
    expect(body).toContain("`cross-spawn` `7.0.6`");
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).toContain("**critical**");
  });
});

describe("with the network stubbed", () => {
  afterEach(() => vi.unstubAllGlobals());

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  test("loadReleaseLine reads the lockfile of the latest release's branch", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/releases/latest") ? json({ tag_name: "6.2.7" }) : new Response(lockfile)
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadReleaseLine("formbricks/formbricks", "token")).resolves.toEqual(releaseLine);
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://api.github.com/repos/formbricks/formbricks/contents/pnpm-lock.yaml?ref=release%2F6.2"
    );
  });

  test("loadReleaseLine turns the gate off without a token, a release or a release branch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadReleaseLine("formbricks/ee", undefined)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 404))
    );
    await expect(loadReleaseLine("formbricks/ee", "token")).resolves.toBeNull();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/releases/latest") ? json({ tag_name: "1.4.0" }) : json({}, 404)
      )
    );
    await expect(loadReleaseLine("formbricks/ee", "token")).resolves.toBeNull();
  });

  test("loadReleaseLine fails loudly on an API error instead of closing tickets unchecked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({}, 500))
    );
    await expect(loadReleaseLine("formbricks/formbricks", "token")).rejects.toThrow("GitHub API 500");
  });

  // Routes Linear GraphQL calls by operation name and records the mutations.
  const stubLinear = (issue: unknown) => {
    const mutations: { query: string; variables: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(init.body as string);
        if (query.includes("query ExistingIssue")) return json({ data: { issues: { nodes: [issue] } } });
        if (query.includes("query Label")) {
          return json({ data: { issueLabels: { nodes: [{ id: "label-id" }] } } });
        }
        if (query.includes("query TeamStates")) {
          return json({
            data: { team: { states: { nodes: [{ id: "done-id", name: "Done", type: "completed" }] } } },
          });
        }
        mutations.push({ query, variables });
        return json({
          data: {
            issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "https://linear.app/x" } },
            commentCreate: { success: true },
          },
        });
      })
    );
    return mutations;
  };

  const openIssue = (labels: string[] = []) => ({
    id: "issue-id",
    state: { id: "s", name: "In Review", type: "started" },
    labels: { nodes: labels.map((name) => ({ name })) },
  });

  test("a held alert gets the backport label and one comment, and stays open", async () => {
    const mutations = stubLinear(openIssue());

    await expect(
      closeResolvedAlert("key", alert(), "[Dependabot #1005]", { id: null }, releaseLine)
    ).resolves.toBe("held");

    expect(mutations).toHaveLength(1);
    expect(mutations[0].variables).toMatchObject({ id: "issue-id", labelId: "label-id" });
    expect(mutations[0].variables.body).toContain("release/6.2");
    expect(mutations[0].query).not.toContain("stateId");
  });

  test("a ticket already carrying the label is held without another write", async () => {
    const mutations = stubLinear(openIssue(["vulnerability", "backport-6.2"]));

    await expect(
      closeResolvedAlert("key", alert(), "[Dependabot #1005]", { id: null }, releaseLine)
    ).resolves.toBe("held");
    expect(mutations).toHaveLength(0);
  });

  test("the ticket closes once the release branch is clean", async () => {
    const mutations = stubLinear(openIssue(["backport-6.2"]));
    const patched = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };

    await expect(
      closeResolvedAlert("key", alert(), "[Dependabot #1005]", { id: null }, patched)
    ).resolves.toBe("closed");
    expect(mutations[0].variables).toMatchObject({ id: "issue-id", stateId: "done-id" });
  });

  test("a ticket someone already closed is left alone", async () => {
    const mutations = stubLinear({
      ...openIssue(),
      state: { id: "c", name: "Canceled", type: "canceled" },
    });

    await expect(
      closeResolvedAlert("key", alert(), "[Dependabot #1005]", { id: null }, releaseLine)
    ).resolves.toBeNull();
    expect(mutations).toHaveLength(0);
  });
});
