import { afterEach, describe, expect, test, vi } from "vitest";
import {
  LINEAR_TODO_STATE_ID,
  backportChildFor,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  closeResolvedAlert,
  isInVulnerableRange,
  loadReleaseLine,
  lockfileVersions,
  reconcileResolved,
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
      security_vulnerability: { severity: "high", vulnerable_version_range: ">= 8.0.0, < 8.0.2" },
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 8.0.0, < 8.0.2",
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 7.1.0",
          },
          { package: { name: "other", ecosystem: "npm" }, vulnerable_version_range: "< 99.0.0" },
        ],
      },
    });
    expect(releaseLineHold(otherMajor, releaseLine)?.versions).toEqual(["7.0.6"]);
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

describe("with the network stubbed", () => {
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

  // Routes Linear GraphQL calls by operation name and records the mutations.
  const stubLinear = (
    issue: unknown,
    { labels = [{ id: "label-id", team: null }], failCreate = false } = {}
  ) => {
    const mutations: { query: string; variables: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(init.body as string);
        if (query.includes("query ExistingIssue"))
          return json({ data: { issues: { nodes: issue ? [issue] : [] } } });
        if (query.includes("query BackportChildren")) {
          const nodes = (issue as { children?: { nodes?: unknown[] } } | null)?.children?.nodes ?? [];
          return json({
            data: {
              issue: { children: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } },
            },
          });
        }
        if (query.includes("query Label")) return json({ data: { issueLabels: { nodes: labels } } });
        if (query.includes("query TeamStates")) {
          return json({
            data: { team: { states: { nodes: [{ id: "done-id", name: "Done", type: "completed" }] } } },
          });
        }
        mutations.push({ query, variables });
        if (failCreate && query.includes("mutation CreateIssue")) {
          return json({ errors: [{ message: "boom" }] });
        }
        if (query.includes("mutation CreateIssue")) {
          return json({
            data: {
              issueCreate: { success: true, issue: { identifier: "ENG-2000", url: "https://linear.app/b" } },
            },
          });
        }
        return json({
          data: {
            issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "https://linear.app/x" } },
          },
        });
      })
    );
    return mutations;
  };

  const child = (overrides: Record<string, unknown> = {}) => ({
    id: "child-id",
    identifier: "ENG-2000",
    title: "Backport to release/6.2: cross-spawn",
    state: { id: "s", name: "Todo", type: "unstarted" },
    labels: { nodes: [{ name: "backport-6.2" }] },
    ...overrides,
  });
  const openIssue = (children: unknown[] = []) => ({
    id: "issue-id",
    identifier: "ENG-1005",
    url: "https://linear.app/formbricks/issue/ENG-1005",
    state: { id: "s", name: "In Review", type: "started" },
    children: { nodes: children },
  });
  const mutationNames = (mutations: { query: string }[]) =>
    mutations.map((m) => m.query.match(/mutation (\w+)/)?.[1]);
  const run = (line: typeof releaseLine | null = releaseLine, input = alert()) =>
    closeResolvedAlert("key", input, "[Dependabot #1005]", { id: null }, line);

  test("a held alert gets one backport sub-ticket in Todo under the ticket", async () => {
    const mutations = stubLinear(openIssue());

    await expect(run()).resolves.toBe("held");

    expect(mutationNames(mutations)).toEqual(["CreateIssue"]);
    const input = mutations[0].variables.input as Record<string, unknown>;
    expect(input).toMatchObject({
      title: "Backport to release/6.2: cross-spawn",
      parentId: "issue-id",
      stateId: LINEAR_TODO_STATE_ID,
      labelIds: ["label-id"],
      priority: 1,
    });
    expect(String(input.description)).toContain(
      "[ENG-1005](https://linear.app/formbricks/issue/ENG-1005): the Dependabot alert is fixed on `main`"
    );
    expect(String(input.description)).toContain("`cross-spawn`");
    expect(String(input.description)).toContain("`7.0.6`");
    expect(String(input.description)).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
  });

  test("a backport sub-ticket already there is held without a write", async () => {
    const mutations = stubLinear(openIssue([child()]));

    await expect(run()).resolves.toBe("held");
    expect(mutations).toHaveLength(0);
  });

  test("a backport sub-ticket is found by its title when the label is missing", async () => {
    const mutations = stubLinear(openIssue([child({ labels: { nodes: [] } })]));

    await expect(run()).resolves.toBe("held");
    expect(mutations).toHaveLength(0);
  });

  test("a closed backport sub-ticket is not reopened and no second one is created", async () => {
    const mutations = stubLinear(openIssue([child({ state: { id: "c", name: "Done", type: "completed" } })]));

    await expect(run()).resolves.toBe("held");
    expect(mutations).toHaveLength(0);
  });

  test("with no usable backport label the sub-ticket is still created and found next run", async () => {
    const mutations = stubLinear(openIssue(), {
      labels: [{ id: "x", team: { id: "another-team" } }] as never,
    });

    await expect(run()).resolves.toBe("held");
    expect(mutationNames(mutations)).toEqual(["CreateIssue"]);
    expect(mutations[0].variables.input).toMatchObject({ labelIds: [] });

    const retry = stubLinear(openIssue([child({ labels: { nodes: [] } })]));
    await expect(run()).resolves.toBe("held");
    expect(retry).toHaveLength(0);
  });

  test("a failed sub-ticket creation is retried by the next run", async () => {
    stubLinear(openIssue(), { failCreate: true });
    await expect(run()).rejects.toThrow("Linear API error");

    const retry = stubLinear(openIssue());
    await expect(run()).resolves.toBe("held");
    expect(mutationNames(retry)).toEqual(["CreateIssue"]);
  });

  test("a clean branch closes the open backport sub-ticket, then the parent", async () => {
    const mutations = stubLinear(openIssue([child()]));
    const patched = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };

    await expect(run(patched)).resolves.toBe("closed");
    expect(mutationNames(mutations)).toEqual(["SetIssueState", "SetIssueState"]);
    expect(mutations[0].variables).toEqual({ id: "child-id", stateId: "done-id" });
    expect(mutations[1].variables).toEqual({ id: "issue-id", stateId: "done-id" });
  });

  test("a clean branch with the sub-ticket already closed closes only the parent", async () => {
    const mutations = stubLinear(openIssue([child({ state: { id: "c", name: "Done", type: "completed" } })]));
    const patched = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };

    await expect(run(patched)).resolves.toBe("closed");
    expect(mutationNames(mutations)).toEqual(["SetIssueState"]);
    expect(mutations[0].variables).toEqual({ id: "issue-id", stateId: "done-id" });
  });

  test.each([
    ["the gate is off", null, alert()],
    ["the alert was dismissed", releaseLine, alert({ state: "dismissed" })],
  ])("closes as before when %s", async (_name, line, input) => {
    const mutations = stubLinear(openIssue());

    await expect(run(line, input)).resolves.toBe("closed");
    expect(mutations).toHaveLength(1);
    expect(mutations[0].variables).toMatchObject({ stateId: "done-id" });
  });

  test("a failed release-line read closes nothing and counts one failure", async () => {
    const mutations = stubLinear(openIssue());
    const counts = { closed: 0, held: 0, failed: 0 };

    await reconcileResolved(
      "key",
      [alert(), alert({ state: "dismissed" })],
      () => Promise.reject(new Error("GitHub API 503")),
      counts
    );

    expect(counts).toEqual({ closed: 0, held: 0, failed: 1 });
    expect(mutations).toHaveLength(0);
  });

  test("the reconcile pass counts held and closed tickets", async () => {
    stubLinear(openIssue());
    const counts = { closed: 0, held: 0, failed: 0 };

    await reconcileResolved("key", [alert(), alert({ state: "dismissed" })], async () => releaseLine, counts);

    expect(counts).toEqual({ closed: 1, held: 1, failed: 0 });
  });

  test("a ticket someone already closed is left alone and gets no backport", async () => {
    const mutations = stubLinear({ ...openIssue(), state: { id: "c", name: "Canceled", type: "canceled" } });

    await expect(run()).resolves.toBeNull();
    expect(mutations).toHaveLength(0);
  });
});
