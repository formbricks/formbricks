import { afterEach, describe, expect, test, vi } from "vitest";
import {
  LINEAR_TODO_STATE_ID,
  REPOSITORIES,
  closeResolvedAlert,
  reconcileResolved,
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
