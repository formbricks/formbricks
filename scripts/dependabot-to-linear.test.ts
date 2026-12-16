import { afterEach, describe, expect, test, vi } from "vitest";
import {
  LINEAR_TODO_STATE_ID,
  REPOSITORIES,
  closeResolvedAlert,
  loadChildren,
  loadTicketIndex,
  reconcileResolved,
  syncOpenAlert,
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

describe("with the network stubbed", () => {
  afterEach(() => vi.unstubAllGlobals());

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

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
  const run = (line: typeof releaseLine | null = releaseLine, input = alert(), options = {}) =>
    closeResolvedAlert("key", input, "[Dependabot #1005]", { id: null }, line, undefined, options);

  // ---- dry run: logs what it would write and sends no Linear mutation ----
  const dry = { dryRun: true };
  const closedIssue = { ...openIssue(), state: { id: "c", name: "Done", type: "completed" } };
  const newIssue = { titlePrefix: "[Dependabot #1005]", title: "[Dependabot #1005] ws — S", priority: 2 };
  const cleanLine = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };
  const logged = async (act: () => Promise<unknown>) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const outcome = await act();
    const lines = log.mock.calls.map((call) => String(call[0]));
    log.mockRestore();
    return { outcome, lines };
  };

  test.each([
    ["create", null, "created", 'would create "[Dependabot #1005] ws — S" [priority 2]'],
    ["reopen", closedIssue, "reopened", 'would reopen [Dependabot #1005] (alert open; was "Done")'],
  ])("a dry run of the create pass sends no mutation on %s", async (_name, existing, outcome, line) => {
    const mutations = stubLinear(existing);

    const result = await logged(() => syncOpenAlert("key", newIssue, undefined, dry));

    expect(result).toEqual({ outcome, lines: [line] });
    expect(mutations).toHaveLength(0);
  });

  test.each([
    [
      "close",
      () => run(null, alert({ state: "dismissed" }), dry),
      [],
      "closed",
      ['would close [Dependabot #1005] (alert dismissed; was "In Review")'],
    ],
    [
      "backport create",
      () => run(releaseLine, alert(), dry),
      [],
      "held",
      [
        "would create backport Backport to release/6.2: cross-spawn under [Dependabot #1005] (cross-spawn 7.0.6 on release/6.2)",
      ],
    ],
    [
      "backport close",
      () => run(cleanLine, alert(), dry),
      [child()],
      "closed",
      [
        "would close backport ENG-2000 (release/6.2 is clean)",
        'would close [Dependabot #1005] (alert fixed; was "In Review")',
      ],
    ],
  ])(
    "a dry run of the reconcile pass sends no mutation on %s",
    async (_name, act, children, outcome, lines) => {
      const mutations = stubLinear(openIssue(children));

      await expect(logged(act)).resolves.toEqual({ outcome, lines });
      expect(mutations).toHaveLength(0);
    }
  );

  test("the reconcile pass hands dry run down to every alert", async () => {
    const mutations = stubLinear(openIssue());
    const counts = { closed: 0, held: 0, failed: 0 };

    const { lines } = await logged(() =>
      reconcileResolved(
        "key",
        [alert(), alert({ state: "dismissed" })],
        async () => releaseLine,
        counts,
        formbricks,
        undefined,
        dry
      )
    );

    expect(counts).toEqual({ closed: 1, held: 1, failed: 0 });
    expect(lines.every((line) => line.startsWith("would "))).toBe(true);
    expect(mutations).toHaveLength(0);
  });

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

  test("a ticket someone already closed is left alone and gets no backport", async () => {
    const mutations = stubLinear({ ...openIssue(), state: { id: "c", name: "Canceled", type: "canceled" } });

    await expect(run()).resolves.toBeNull();
    expect(mutations).toHaveLength(0);
  });

  // ---- Linear reads ----
  test("of several tickets for one alert, the index keeps an open one, then the newest", async () => {
    const node = (id: string, title: string, type: string, createdAt: string) => ({
      id,
      identifier: id,
      url: "u",
      title,
      createdAt,
      state: { id: "s", name: type, type },
    });
    const nodes = [
      node("closed-new", "[Dependabot ee#1] ws", "completed", "2026-12-10T00:00:00.000Z"),
      node("open-old", "[Dependabot ee#1] ws", "started", "2026-01-01T00:00:00.000Z"),
      node("open-new", "[Dependabot ee#1] ws", "triage", "2026-06-01T00:00:00.000Z"),
      node("open-mid", "[Dependabot ee#1] ws", "unstarted", "2026-03-01T00:00:00.000Z"),
      node("done-old", "[Dependabot ee#2] ws", "canceled", "2026-01-01T00:00:00.000Z"),
      node("done-new", "[Dependabot ee#2] ws", "completed", "2026-02-01T00:00:00.000Z"),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ data: { issues: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } })
      )
    );

    const index = await loadTicketIndex("lin", "[Dependabot ee#");

    expect(index.get("[Dependabot ee#1]")?.id).toBe("open-new");
    expect(index.get("[Dependabot ee#2]")?.id).toBe("done-new");
  });

  test("the sub-ticket read follows hasNextPage to a second page", async () => {
    const cursors: unknown[] = [];
    const page = (ids: string[], endCursor: string | null) =>
      json({
        data: {
          issue: {
            children: {
              nodes: ids.map((id) => ({ id })),
              pageInfo: { hasNextPage: endCursor !== null, endCursor },
            },
          },
        },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { variables } = JSON.parse(init.body as string);
        cursors.push(variables.after);
        return variables.after === "cursor-1" ? page(["c"], null) : page(["a", "b"], "cursor-1");
      })
    );

    const children = await loadChildren("lin", "issue-id");

    expect(children.map((c: { id: string }) => c.id)).toEqual(["a", "b", "c"]);
    expect(cursors).toEqual([null, "cursor-1"]);
  });

  // ---- older supported lines: information only ----
  const withOlder = (...lines: [string, string][]) => ({
    ...releaseLine,
    older: lines.map(([branch, version]) => ({ branch, lockfile: olderLockfile(version) })),
  });

  test("the backport sub-ticket names older supported lines still in range as information only", async () => {
    const mutations = stubLinear(openIssue());

    await expect(run(withOlder(["release/6.1", "7.0.6"], ["release/6.0", "7.1.2"]))).resolves.toBe("held");

    expect(mutationNames(mutations)).toEqual(["CreateIssue"]);
    const description = String((mutations[0].variables.input as Record<string, unknown>).description);
    expect(description).toContain("Still in range on older supported lines (information only; no label):");
    expect(description).toContain("`release/6.1` (`7.0.6`)");
    expect(description).not.toContain("release/6.0");
  });

  test("a ticket someone already closed gets no older-line text and no write", async () => {
    const mutations = stubLinear({ ...openIssue(), state: { id: "c", name: "Done", type: "completed" } });

    await expect(run(withOlder(["release/6.1", "7.0.6"]))).resolves.toBeNull();
    expect(mutations).toHaveLength(0);
  });

  test("reconcile counts an older branch read failure as a failure", async () => {
    stubLinear(openIssue());
    const counts = { closed: 0, held: 0, failed: 0 };
    const line = { ...releaseLine, olderFailed: 1 };

    await reconcileResolved("key", [alert()], async () => line, counts, formbricks);

    expect(counts).toEqual({ closed: 0, held: 1, failed: 1 });
  });
});
