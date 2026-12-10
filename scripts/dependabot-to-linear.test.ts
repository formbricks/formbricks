import { afterEach, describe, expect, test, vi } from "vitest";
import {
  OLDER_SUPPORTED_LINES,
  REPOSITORIES,
  backportLabelFor,
  buildIssue,
  closeResolvedAlert,
  fetchAllAlerts,
  holdComment,
  isInVulnerableRange,
  loadReleaseLine,
  loadTicketIndex,
  lockfileVersions,
  olderLineExposures,
  reconcileResolved,
  releaseBranchFor,
  releaseLineHold,
  syncAll,
  syncRepository,
  titlePrefixFor,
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

const formbricks = REPOSITORIES[0];
const releaseLine = {
  branch: "release/6.2",
  tag: "6.2.7",
  lockfile,
  olderFailed: 0,
  older: [] as { branch: string; lockfile: string }[],
};
const olderLockfile = (version: string) => lockfile.replaceAll("7.0.6", version);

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

describe("hold marker", () => {
  test("names the backport label after the branch", () => {
    expect(backportLabelFor("release/6.2")).toBe("backport-6.2");
  });

  test("the comment names the branch, the versions, the range and the upstream severity", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const body = holdComment(alert(), hold);
    expect(body.startsWith("Fixed on main, still open on release/6.2 (latest release 6.2.7).")).toBe(true);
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

  // Routes Linear GraphQL calls by operation name and records the mutations.
  const stubLinear = (
    issue: unknown,
    { labels = [{ id: "label-id", team: null }], failComment = false } = {}
  ) => {
    const mutations: { query: string; variables: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(init.body as string);
        if (query.includes("query ExistingIssue")) return json({ data: { issues: { nodes: [issue] } } });
        if (query.includes("query HoldMarks")) return json({ data: { issue } });
        if (query.includes("query Label")) return json({ data: { issueLabels: { nodes: labels } } });
        if (query.includes("query TeamStates")) {
          return json({
            data: { team: { states: { nodes: [{ id: "done-id", name: "Done", type: "completed" }] } } },
          });
        }
        mutations.push({ query, variables });
        if (failComment && query.includes("commentCreate")) return json({ errors: [{ message: "boom" }] });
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

  const marker = "Fixed on main, still open on release/6.2 (latest release 6.2.7).";
  const openIssue = (labels: string[] = [], comments: string[] = []) => ({
    id: "issue-id",
    state: { id: "s", name: "In Review", type: "started" },
    labels: { nodes: labels.map((name) => ({ name })) },
    comments: { nodes: comments.map((body) => ({ body })) },
  });
  const run = (line: typeof releaseLine | null = releaseLine, input = alert()) =>
    closeResolvedAlert("key", input, "[Dependabot #1005]", { id: null }, line);

  test("a held alert gets the backport label, then one comment, and stays open", async () => {
    const mutations = stubLinear(openIssue());

    await expect(run()).resolves.toBe("held");

    expect(mutations.map((m) => m.query.match(/mutation (\w+)/)?.[1])).toEqual(["HoldLabel", "HoldComment"]);
    expect(mutations[0].variables).toEqual({ id: "issue-id", labelId: "label-id" });
    expect(mutations[1].variables.body).toContain(marker);
  });

  test("a ticket already labelled and commented is held without another write", async () => {
    const mutations = stubLinear(openIssue(["vulnerability", "backport-6.2"], [`${marker}\n\nrest`]));

    await expect(run()).resolves.toBe("held");
    expect(mutations).toHaveLength(0);
  });

  test("a label set by triage does not suppress the comment", async () => {
    const mutations = stubLinear(openIssue(["backport-6.2"]));

    await expect(run()).resolves.toBe("held");
    expect(mutations.map((m) => m.query.match(/mutation (\w+)/)?.[1])).toEqual(["HoldComment"]);
  });

  test("a failed comment is retried by the next run without labelling twice", async () => {
    stubLinear(openIssue(), { failComment: true });
    await expect(run()).rejects.toThrow("Linear API error");

    const retry = stubLinear(openIssue(["backport-6.2"]));
    await expect(run()).resolves.toBe("held");
    expect(retry.map((m) => m.query.match(/mutation (\w+)/)?.[1])).toEqual(["HoldComment"]);
  });

  test("with no usable backport label the ticket is still held and commented", async () => {
    const mutations = stubLinear(openIssue(), {
      labels: [{ id: "x", team: { id: "another-team" } }] as never,
    });

    await expect(run()).resolves.toBe("held");
    expect(mutations.map((m) => m.query.match(/mutation (\w+)/)?.[1])).toEqual(["HoldComment"]);
  });

  test("the ticket closes once the release branch is clean", async () => {
    const mutations = stubLinear(openIssue(["backport-6.2"], [marker]));
    const patched = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };

    await expect(run(patched)).resolves.toBe("closed");
    expect(mutations[0].variables).toMatchObject({ id: "issue-id", stateId: "done-id" });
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
      counts,
      formbricks
    );

    expect(counts).toEqual({ closed: 0, held: 0, failed: 1 });
    expect(mutations).toHaveLength(0);
  });

  test("the reconcile pass counts held and closed tickets", async () => {
    stubLinear(openIssue());
    const counts = { closed: 0, held: 0, failed: 0 };

    await reconcileResolved(
      "key",
      [alert(), alert({ state: "dismissed" })],
      async () => releaseLine,
      counts,
      formbricks
    );

    expect(counts).toEqual({ closed: 1, held: 1, failed: 0 });
  });

  test("a ticket someone already closed is left alone", async () => {
    const mutations = stubLinear({ ...openIssue(), state: { id: "c", name: "Canceled", type: "canceled" } });

    await expect(run()).resolves.toBeNull();
    expect(mutations).toHaveLength(0);
  });

  // ---- older supported lines ----
  const withOlder = (...lines: [string, string][]) => ({
    ...releaseLine,
    older: lines.map(([branch, version]) => ({ branch, lockfile: olderLockfile(version) })),
  });
  const olderMarker = (branch: string) => `Fixed on main, still open on ${branch} (older supported line`;
  const queries = (mutations: { query: string }[]) =>
    mutations.map((m) => m.query.match(/mutation (\w+)/)?.[1]);

  test("olderLineExposures names every older line still in range and none that are clean", () => {
    const line = withOlder(["release/6.1", "7.0.6"], ["release/6.0", "7.1.2"], ["release/5.4", "7.0.1"]);
    expect(olderLineExposures(alert(), line)).toEqual([
      { branch: "release/6.1", pkg: "cross-spawn", versions: ["7.0.6"] },
      { branch: "release/5.4", pkg: "cross-spawn", versions: ["7.0.1"] },
    ]);
    expect(olderLineExposures(alert({ state: "dismissed" }), line)).toEqual([]);
    expect(olderLineExposures(alert(), null)).toEqual([]);
  });

  test("an older line is labelled and commented, and the ticket still closes when the deployed line is clean", async () => {
    const mutations = stubLinear(openIssue());
    const line = { ...withOlder(["release/6.1", "7.0.6"]), lockfile: olderLockfile("7.1.2") };

    await expect(run(line)).resolves.toBe("closed");

    // Labelled and commented first: nothing writes to the ticket once it is closed.
    expect(queries(mutations)).toEqual(["HoldLabel", "HoldComment", "SetIssueState"]);
    expect(mutations[0].variables).toEqual({ id: "issue-id", labelId: "label-id" });
    const body = mutations[1].variables.body as string;
    expect(body.startsWith(`${olderMarker("release/6.1")}, next regular patch).`)).toBe(true);
    expect(body).toContain("`cross-spawn` `7.0.6`");
    expect(mutations[2].variables).toMatchObject({ stateId: "done-id" });
  });

  test("a held ticket also gets its older lines, one comment per line", async () => {
    const mutations = stubLinear(openIssue());

    await expect(run(withOlder(["release/6.1", "7.0.6"], ["release/6.0", "7.0.6"]))).resolves.toBe("held");

    expect(queries(mutations)).toEqual([
      "HoldLabel",
      "HoldComment",
      "HoldLabel",
      "HoldComment",
      "HoldLabel",
      "HoldComment",
    ]);
    const bodies = mutations.filter((m) => m.variables.body).map((m) => m.variables.body as string);
    expect(bodies[0]).toContain(marker);
    expect(bodies[1]).toContain(olderMarker("release/6.1"));
    expect(bodies[2]).toContain(olderMarker("release/6.0"));
  });

  test("a line joining the set later only adds its own comment", async () => {
    const mutations = stubLinear(
      openIssue(
        ["backport-6.2", "backport-6.1"],
        [`${marker}\n\nrest`, `${olderMarker("release/6.1")}, next regular patch).\n\nrest`]
      )
    );

    await expect(run(withOlder(["release/6.1", "7.0.6"], ["release/5.4", "7.0.6"]))).resolves.toBe("held");

    expect(queries(mutations)).toEqual(["HoldLabel", "HoldComment"]);
    expect(mutations[1].variables.body).toContain(olderMarker("release/5.4"));
  });

  test("a marker for release/6.1 is not taken for release/6.10", async () => {
    const mutations = stubLinear(
      openIssue(["backport-6.10"], [`${olderMarker("release/6.10")}, next regular patch).`])
    );

    await run(withOlder(["release/6.1", "7.0.6"]));

    expect(mutations.some((m) => String(m.variables.body).includes(olderMarker("release/6.1")))).toBe(true);
  });

  test("an unchanged set writes nothing", async () => {
    const mutations = stubLinear(
      openIssue(["backport-6.1"], [`${olderMarker("release/6.1")}, next regular patch).`])
    );
    const line = { ...withOlder(["release/6.1", "7.0.6"]), lockfile: olderLockfile("7.1.2") };

    await expect(run(line)).resolves.toBe("closed");
    expect(queries(mutations)).toEqual(["SetIssueState"]);
  });

  test("a ticket someone already closed gets no older-line label", async () => {
    const mutations = stubLinear({ ...openIssue(), state: { id: "c", name: "Done", type: "completed" } });

    await expect(run(withOlder(["release/6.1", "7.0.6"]))).resolves.toBeNull();
    expect(mutations).toHaveLength(0);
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

    stubLinear(openIssue());
    const counts = { closed: 0, held: 0, failed: 0 };
    await reconcileResolved("key", [alert()], async () => line, counts, formbricks);
    expect(counts).toEqual({ closed: 0, held: 1, failed: 1 });
  });

  test("a label a person removed is not put back once the comment is there", async () => {
    const mutations = stubLinear(openIssue([], [`${marker}\n\nrest`]));

    await expect(run()).resolves.toBe("held");
    expect(mutations).toHaveLength(0);
  });

  test("the older lines are listed in one place and the deployed line is not among them", () => {
    expect(OLDER_SUPPORTED_LINES).toEqual(["release/6.1", "release/6.0", "release/5.4"]);
  });
});

// ---- many repositories ----
describe("repositories and ticket titles", () => {
  const byRepo = (repo: string) => REPOSITORIES.find((c) => c.repo === repo)!;
  const ee = byRepo("formbricks/ee");

  test("formbricks keeps its bare prefix and every other repository carries its name", () => {
    expect(titlePrefixFor(byRepo("formbricks/formbricks"), 233)).toBe("[Dependabot #233]");
    expect(titlePrefixFor(ee, 233)).toBe("[Dependabot ee#233]");
    expect(titlePrefixFor(byRepo("formbricks/react-native"), 9)).toBe("[Dependabot react-native#9]");
  });

  test("the list holds the repositories with Dependabot, once, without infra and license-app", () => {
    const names = REPOSITORIES.map((c) => c.repo);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain("formbricks/infra");
    expect(names).not.toContain("formbricks/license-app");
    expect(names).toEqual(
      expect.arrayContaining(["formbricks/formbricks", "formbricks/ee", "formbricks/hub"])
    );
    // Only public repositories can be gated: the automatic token reads nothing private.
    expect(REPOSITORIES.filter((c) => c.releaseGate).map((c) => c.repo)).toEqual([
      "formbricks/formbricks",
      "formbricks/js",
    ]);
    expect(byRepo("formbricks/formbricks").releaseGate?.olderLines).toBe(OLDER_SUPPORTED_LINES);
    expect(byRepo("formbricks/js").releaseGate?.olderLines).toEqual([]);
  });

  test("the ticket names the repository and links the alert there", () => {
    const issue = buildIssue(
      {
        number: 233,
        html_url: "https://evil.example/x",
        dependency: { package: { name: "ws", ecosystem: "npm" } },
        security_vulnerability: { severity: "high" },
        security_advisory: { summary: "S" },
      },
      ee
    );
    expect(issue.title.startsWith("[Dependabot ee#233] ws — S")).toBe(true);
    expect(issue.description).toContain(
      "[formbricks/ee#233](https://github.com/formbricks/ee/security/dependabot/233)"
    );
    expect(issue.description).toContain("**Repository:** `formbricks/ee`");
    expect(issue.description).not.toContain("evil.example");
  });
});

describe("syncing every repository", () => {
  afterEach(() => vi.unstubAllGlobals());
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const config = (repo: string) => REPOSITORIES.find((c) => c.repo === repo)!;

  // In-memory Linear: `startsWith` filter as the real API applies it, pagination by 250.
  const linearWith = (titles: string[]) => {
    const created: string[] = [];
    const issues = titles.map((title, i) => ({
      id: `id-${i}`,
      title,
      state: { id: "s", name: "Triage", type: "triage" },
    }));
    const fetchLinear = async (init: RequestInit) => {
      const { query, variables } = JSON.parse(init.body as string);
      if (query.includes("query TicketIndex")) {
        const matching = issues.filter((i) => i.title.startsWith(variables.stem));
        const from = variables.after ? Number(variables.after) : 0;
        const nodes = matching.slice(from, from + 250);
        const next = from + 250;
        return json({
          data: {
            issues: { nodes, pageInfo: { hasNextPage: next < matching.length, endCursor: String(next) } },
          },
        });
      }
      if (query.includes("query HoldMarks")) {
        return json({ data: { issue: { labels: { nodes: [] }, comments: { nodes: [] } } } });
      }
      if (query.includes("query Label")) return json({ data: { issueLabels: { nodes: [] } } });
      if (query.includes("mutation HoldComment")) {
        created.push(`comment: ${String(variables.body).split("\n")[0]}`);
        return json({ data: { commentCreate: { success: true } } });
      }
      if (query.includes("mutation CreateIssue")) {
        created.push(variables.input.title);
        return json({ data: { issueCreate: { success: true, issue: { identifier: "ENG-9", url: "u" } } } });
      }
      throw new Error(`unexpected Linear call: ${query.slice(0, 40)}`);
    };
    return { created, fetchLinear };
  };

  const dependabotAlert = (number: number, state = "open") => ({
    number,
    state,
    dependency: {
      package: { name: "ws", ecosystem: "npm" },
      scope: "runtime",
      manifest_path: "pnpm-lock.yaml",
    },
    security_vulnerability: { severity: "high", vulnerable_version_range: "< 8.0.0" },
    security_advisory: { summary: "S" },
  });

  const stub = (alertsByRepo: Record<string, unknown>, linear: ReturnType<typeof linearWith>) => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.startsWith("https://api.linear.app")) return linear.fetchLinear(init);
        seen.push({ url, auth: new Headers(init.headers).get("authorization") });
        const repo = /repos\/([^/]+\/[^/]+)\/dependabot/.exec(url)?.[1] ?? "";
        const body = alertsByRepo[repo];
        return typeof body === "number" ? json({ message: "nope" }, body) : json(body ?? []);
      })
    );
    return seen;
  };

  test("existing formbricks tickets are neither duplicated nor orphaned, and #10 is not #100", async () => {
    const linear = linearWith([
      "[Dependabot #10] ws — old", // formbricks, bare
      "[Dependabot #100] ws — other alert",
      "[Dependabot ee#10] ws — ee ticket", // another repository, same number
      "[Dependabot ee#1] x — ee",
    ]);
    stub({ "formbricks/formbricks": [dependabotAlert(10), dependabotAlert(1)] }, linear);

    const counts = await syncRepository(config("formbricks/formbricks"), "lin", "gh");

    expect(counts).toMatchObject({ skipped: 1, created: 1, failed: 0 });
    expect(linear.created).toEqual(["[Dependabot #1] ws — S"]);
  });

  test("ee#1 is not ee#10, and a formbricks ticket never matches an ee alert", async () => {
    const linear = linearWith(["[Dependabot ee#10] ws — x", "[Dependabot #1] ws — formbricks"]);
    stub({ "formbricks/ee": [dependabotAlert(1)] }, linear);

    const counts = await syncRepository(config("formbricks/ee"), "lin", "gh");

    expect(counts).toMatchObject({ created: 1, skipped: 0 });
    expect(linear.created).toEqual(["[Dependabot ee#1] ws — S"]);
  });

  test("the ticket index follows Linear's pages", async () => {
    const titles = Array.from({ length: 600 }, (_, i) => `[Dependabot ee#${i + 1}] ws — x`);
    const linear = linearWith(titles);
    stub({}, linear);

    const index = await loadTicketIndex("lin", "[Dependabot ee#");

    expect(index.size).toBe(600);
    expect(index.get("[Dependabot ee#600]")?.id).toBe("id-599");
  });

  test("a repository the token cannot read fails alone and the next one still runs", async () => {
    const linear = linearWith([]);
    stub({ "formbricks/ee": 403, "formbricks/hub": [dependabotAlert(5)] }, linear);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const denied = await syncRepository(config("formbricks/ee"), "lin", "gh");
    const next = await syncRepository(config("formbricks/hub"), "lin", "gh");

    expect(denied).toMatchObject({ failed: 1, created: 0 });
    expect(errors.mock.calls[0][0]).toContain("formbricks/ee");
    expect(next).toMatchObject({ failed: 0, created: 1 });
    expect(linear.created).toEqual(["[Dependabot hub#5] ws — S"]);
    errors.mockRestore();
  });

  test("the alert token goes only to api.github.com and never into the logs", async () => {
    const linear = linearWith([]);
    const seen = stub({ "formbricks/hub": [dependabotAlert(5)] }, linear);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await syncRepository(config("formbricks/hub"), "lin", "secret-gh-token");

    expect(seen.every((r) => r.url.startsWith("https://api.github.com/"))).toBe(true);
    expect(seen.every((r) => r.auth === "Bearer secret-gh-token")).toBe(true);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-gh-token");
    log.mockRestore();
  });

  test("a Link header that points elsewhere is not followed with the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json([], 200, { link: '<https://evil.example/next>; rel="next"' }))
    );
    await expect(fetchAllAlerts("formbricks/hub", "token")).rejects.toThrow("non-GitHub-API link");
  });

  test("js is gated on its latest release branch and reads no older lines", async () => {
    const linear = linearWith(["[Dependabot js#7] ws — x"]);
    const jsAlert = {
      ...dependabotAlert(7, "fixed"),
      security_vulnerability: { severity: "high", vulnerable_version_range: "< 8.0.0" },
    };
    const urls: string[] = [];
    vi.stubEnv("GITHUB_TOKEN", "automatic");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.startsWith("https://api.linear.app")) return linear.fetchLinear(init);
        urls.push(url);
        if (url.includes("/dependabot/alerts")) return json([jsAlert]);
        if (url.endsWith("/releases/latest")) return json({ tag_name: "5.3.0" });
        if (url.includes("/branches/")) return json({});
        return new Response("packages:\n\n  ws@7.5.0:\n    resolution: {}\n");
      })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const counts = await syncRepository(config("formbricks/js"), "lin", "gh");

    expect(counts).toMatchObject({ held: 1, failed: 0 });
    expect(urls.filter((u) => u.includes("/branches/"))).toEqual([
      "https://api.github.com/repos/formbricks/js/branches/release%2F5.3",
    ]);
    expect(linear.created[0]).toContain("Fixed on main, still open on release/5.3 (latest release 5.3.0)");
    log.mockRestore();
    vi.unstubAllEnvs();
  });

  test("a repository without a release gate closes as before and does not read branches", async () => {
    const linear = linearWith(["[Dependabot hub#7] ws — x"]);
    const seen = stub({ "formbricks/hub": [dependabotAlert(7, "fixed")] }, linear);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("GITHUB_TOKEN", "automatic");
    // Closing needs the done state; answer that query too.
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.startsWith("https://api.linear.app")) {
        const { query } = JSON.parse(init.body as string);
        if (query.includes("query TeamStates")) {
          return json({
            data: { team: { states: { nodes: [{ id: "d", name: "Done", type: "completed" }] } } },
          });
        }
        if (query.includes("mutation SetIssueState")) {
          return json({ data: { issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "u" } } } });
        }
      }
      return base(url, init);
    });

    const counts = await syncRepository(config("formbricks/hub"), "lin", "gh");

    expect(counts).toMatchObject({ closed: 1, failed: 0 });
    expect(seen.some((r) => r.url.includes("/releases/") || r.url.includes("/branches/"))).toBe(false);
    log.mockRestore();
    vi.unstubAllEnvs();
  });

  test("syncAll keeps going when one repository throws and sums the counts", async () => {
    const linear = linearWith([]);
    stub({ "formbricks/hub": [dependabotAlert(5)] }, linear);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exploding = {
      repo: "formbricks/ee",
      get releaseGate(): never {
        throw new Error("config exploded");
      },
    };

    const total = await syncAll([exploding, config("formbricks/hub")], "lin", "gh");

    expect(total).toMatchObject({ created: 1, failed: 1 });
    expect(linear.created).toEqual(["[Dependabot hub#5] ws — S"]);
    expect(log.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining([expect.stringContaining("formbricks/hub: created=1")])
    );
    spy.mockRestore();
    log.mockRestore();
  });
});
