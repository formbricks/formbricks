import { afterEach, describe, expect, test, vi } from "vitest";
import { LINEAR_TODO_STATE_ID, reconcileResolved } from "./dependabot-to-linear.mjs";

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
const cleanLine = { ...releaseLine, lockfile: lockfile.replaceAll("7.0.6", "7.1.2") };

const OPEN = { id: "s", name: "In Review", type: "started" };
const DONE = { id: "d", name: "Done", type: "completed" };
const CANCELED = { id: "c", name: "Canceled", type: "canceled" };

type Ticket = {
  id: string;
  identifier: string;
  url: string;
  title: string;
  priority?: number;
  state: typeof OPEN;
};
type Backport = {
  id: string;
  identifier: string;
  title: string;
  description: string;
  state: typeof OPEN;
  parent: { id: string } | null;
  trashed?: boolean;
};

const ticket = (number: number, state = OPEN): Ticket => ({
  id: `issue-${number}`,
  identifier: `ENG-${number}`,
  url: `https://linear.app/formbricks/issue/ENG-${number}`,
  title: `[Dependabot #${number}] cross-spawn — ReDoS`,
  priority: 0,
  state,
});
const hazelTitle = (number: number) => `Backport to release/6.2: [Dependabot #${number}] cross-spawn — ReDoS`;
const backport = (overrides: Partial<Backport> = {}): Backport => ({
  id: "backport-id",
  identifier: "ENG-2000",
  title: "Backport to release/6.2: cross-spawn",
  description: "- **Package:** `cross-spawn`\n- **Dependabot alerts:** #1005",
  state: { id: "t", name: "Todo", type: "unstarted" },
  parent: { id: "issue-1005" },
  ...overrides,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Stub = {
  tickets?: Record<number, Ticket | null | "fail">;
  backports?: Backport[][];
  labels?: unknown[];
  failCreate?: boolean;
  failBackports?: boolean;
};

// Routes Linear GraphQL calls by operation name and records the mutations. `backports` is a list of pages.
const stubLinear = ({
  tickets = {},
  backports = [[]],
  labels = [{ id: "label-id", team: null }],
  failCreate = false,
  failBackports = false,
}: Stub) => {
  const mutations: { name: string; variables: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(init.body as string);
      if (query.includes("query ExistingIssue")) {
        const number = Number(/#(\d+)\]/.exec(variables.prefix)?.[1]);
        const found = tickets[number];
        if (found === "fail") return json({ errors: [{ message: "lookup boom" }] });
        return json({ data: { issues: { nodes: found ? [found] : [] } } });
      }
      if (query.includes("query BackportTickets")) {
        if (!query.includes("includeArchived: true")) throw new Error("backport read skips archived tickets");
        if (failBackports) return json({ errors: [{ message: "backports boom" }] });
        const page = variables.after ? Number(variables.after) : 0;
        const hasNextPage = page + 1 < backports.length;
        return json({
          data: {
            issues: {
              nodes: backports[page],
              pageInfo: { hasNextPage, endCursor: hasNextPage ? String(page + 1) : null },
            },
          },
        });
      }
      if (query.includes("query Label")) {
        const nodes = labels.map((label) => ({ ...label, id: `${label.id}:${variables.name}` }));
        return json({ data: { issueLabels: { nodes } } });
      }
      if (query.includes("query TeamStates")) {
        return json({
          data: { team: { states: { nodes: [{ id: "done-id", name: "Done", type: "completed" }] } } },
        });
      }
      const name = /mutation (\w+)/.exec(query)?.[1] ?? "unknown";
      mutations.push({ name, variables });
      if (name === "CreateIssue") {
        if (failCreate) return json({ errors: [{ message: "create boom" }] });
        return json({
          data: {
            issueCreate: {
              success: true,
              issue: { id: "new-id", identifier: "ENG-3000", url: "https://linear.app/b" },
            },
          },
        });
      }
      return json({
        data: { issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "https://linear.app/x" } } },
      });
    })
  );
  return mutations;
};

const newCounts = () => ({ closed: 0, held: 0, backportsOpened: 0, backportsClosed: 0, failed: 0 });

const reconcile = async (alerts: unknown[], line: typeof releaseLine | null = releaseLine) => {
  const counts = newCounts();
  await reconcileResolved("key", alerts, async () => line, counts);
  return counts;
};

const created = (mutations: { name: string; variables: Record<string, unknown> }[]) =>
  mutations.filter((m) => m.name === "CreateIssue").map((m) => m.variables.input as Record<string, unknown>);
const closedIds = (mutations: { name: string; variables: Record<string, unknown> }[]) =>
  mutations.filter((m) => m.name === "SetIssueState").map((m) => m.variables.id);

describe("reconcileResolved with Linear stubbed", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("a held alert gets one backport sub-ticket in Todo under its open ticket, which stays open", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) } });

    const counts = await reconcile([alert()]);

    expect(counts).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(mutations.map((m) => m.name)).toEqual(["CreateIssue"]);
    const [input] = created(mutations);
    expect(input).toMatchObject({
      title: hazelTitle(1005),
      parentId: "issue-1005",
      stateId: LINEAR_TODO_STATE_ID,
      estimate: 2,
      labelIds: ["label-id:backport-6.2", "label-id:security", "label-id:Critical"],
      priority: 1,
    });
    expect(String(input.description)).toContain(
      "[ENG-1005](https://linear.app/formbricks/issue/ENG-1005): the Dependabot alert is fixed on `main`"
    );
    expect(String(input.description)).toContain("`7.0.6`");
    expect(String(input.description)).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
  });

  test("the backport takes the parent's priority, set from our own rating", async () => {
    const mutations = stubLinear({ tickets: { 1005: { ...ticket(1005), priority: 2 } } });

    await reconcile([alert()]);

    expect(created(mutations)[0]).toMatchObject({ parentId: "issue-1005", priority: 2 });
  });

  test("a parent with no priority (0) leaves the backport the upstream severity's", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) } });

    await reconcile([alert()]);

    expect(created(mutations)[0]).toMatchObject({ parentId: "issue-1005", priority: 1 });
  });

  test("a closed ticket still gets the backport sub-ticket, and is not reopened", async () => {
    const mutations = stubLinear({ tickets: { 1005: { ...ticket(1005, DONE), priority: 3 } } });

    const counts = await reconcile([alert()]);

    expect(counts).toEqual({ ...newCounts(), backportsOpened: 1 });
    expect(mutations.map((m) => m.name)).toEqual(["CreateIssue"]);
    expect(created(mutations)[0]).toMatchObject({
      parentId: "issue-1005",
      stateId: LINEAR_TODO_STATE_ID,
      priority: 3,
    });
  });

  test("several alerts on one package get one sub-ticket, under the open ticket of the most severe", async () => {
    const mutations = stubLinear({
      tickets: { 1001: ticket(1001, DONE), 1002: ticket(1002), 1003: ticket(1003) },
    });
    const high = { severity: "high", vulnerable_version_range: "< 7.0.7", first_patched_version: null };

    const counts = await reconcile([
      alert({ number: 1001 }),
      alert({ number: 1002 }),
      alert({ number: 1003, security_vulnerability: high }),
    ]);

    expect(counts).toEqual({ ...newCounts(), held: 2, backportsOpened: 1 });
    const inputs = created(mutations);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({ parentId: "issue-1002", priority: 1 });
    expect(String(inputs[0].description)).toContain("- **Dependabot alerts:** #1001, #1002, #1003");
    expect(String(inputs[0].description)).toContain("`< 7.0.7` (patched in none)");
    expect(closedIds(mutations)).toEqual([]);
  });

  test("a backport Hazel opened at triage under the ticket holds it, and no second one is created", async () => {
    const hazel = backport({
      title: hazelTitle(1001),
      description: "Hazel's text",
      parent: { id: "issue-1001" },
    });
    const mutations = stubLinear({
      tickets: { 1001: ticket(1001), 1002: ticket(1002) },
      backports: [[hazel]],
    });

    expect(await reconcile([alert({ number: 1001 }), alert({ number: 1002 })])).toEqual({
      ...newCounts(),
      held: 2,
    });
    expect(mutations).toHaveLength(0);
  });

  test.each([
    ["open", { id: "t", name: "In Review", type: "started" }],
    ["canceled", CANCELED],
  ])("Hazel's %s backport under an archived ticket still counts, by its title", async (_name, state) => {
    const hazel = backport({ title: hazelTitle(1005), description: "Hazel's text", state });
    const mutations = stubLinear({ tickets: { 1005: null }, backports: [[hazel]] });

    expect(await reconcile([alert()])).toEqual(newCounts());
    expect(mutations).toHaveLength(0);
  });

  test("a backport under an unrelated ticket, or for another line, is not the package's", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [
        [
          backport({
            id: "elsewhere",
            title: hazelTitle(900),
            parent: { id: "issue-900" },
            description: "- **Dependabot alerts:** #900",
          }),
          backport({
            id: "line-6.20",
            title: "Backport to release/6.20: cross-spawn",
            parent: { id: "issue-1005" },
            description: "- **Dependabot alerts:** #1005",
          }),
        ],
      ],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(mutations)).toHaveLength(1);
  });

  test("backport tickets are read across pages", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [[backport({ id: "other", title: "Backport to release/6.2: tar" })], [backport()]],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1 });
    expect(mutations).toHaveLength(0);
  });

  test.each([
    ["canceled", CANCELED],
    ["done", DONE],
  ])("a sub-ticket a person %s is not recreated, and the tickets it held close", async (_name, state) => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [[backport({ state })]],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), closed: 1 });
    expect(mutations.map((m) => m.name)).toEqual(["SetIssueState"]);
    expect(closedIds(mutations)).toEqual(["issue-1005"]);
  });

  test("a closed sub-ticket for older alerts does not cover a new advisory on the same package", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005), 1100: ticket(1100) },
      backports: [[backport({ state: DONE })]],
    });

    const counts = await reconcile([alert(), alert({ number: 1100 })]);

    expect(counts).toEqual({ ...newCounts(), closed: 1, held: 1, backportsOpened: 1 });
    const [input] = created(mutations);
    expect(input).toMatchObject({ parentId: "issue-1100" });
    expect(String(input.description)).toContain("- **Dependabot alerts:** #1100");
    expect(closedIds(mutations)).toEqual(["issue-1005"]);
  });

  test("a canceled sub-ticket without a parent is not recreated", async () => {
    const mutations = stubLinear({
      tickets: { 1005: null },
      backports: [[backport({ state: CANCELED, parent: null })]],
    });

    expect(await reconcile([alert()])).toEqual(newCounts());
    expect(mutations).toHaveLength(0);
  });

  test("an alert whose ticket is archived or gone gets a backport without a parent", async () => {
    const mutations = stubLinear({ tickets: { 1005: null } });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), backportsOpened: 1 });
    const [input] = created(mutations);
    expect(input.title).toBe("Backport to release/6.2: cross-spawn");
    expect(input).not.toHaveProperty("parentId");
    expect(input.priority).toBe(1);
  });

  test("a backport Hazel or a person canceled under the ticket is not recreated, and the ticket closes", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [[backport({ title: hazelTitle(1005), state: CANCELED, description: "made by hand" })]],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), closed: 1 });
    expect(closedIds(mutations)).toEqual(["issue-1005"]);
  });

  test("a closed backport without a parent that names no alerts covers none", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [[backport({ state: CANCELED, description: "made by hand", parent: null })]],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(mutations)).toHaveLength(1);
  });

  test("a clean branch closes Hazel's open backport too", async () => {
    const hazel = backport({ title: hazelTitle(1005), description: "Hazel's text" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[hazel]] });

    expect(await reconcile([alert()], cleanLine)).toEqual({ ...newCounts(), closed: 1, backportsClosed: 1 });
    expect(closedIds(mutations)).toEqual(["backport-id", "issue-1005"]);
  });

  test("a clean branch closes the open sub-ticket first, then the ticket", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[backport()]] });

    expect(await reconcile([alert()], cleanLine)).toEqual({ ...newCounts(), closed: 1, backportsClosed: 1 });
    expect(closedIds(mutations)).toEqual(["backport-id", "issue-1005"]);
  });

  test("a clean branch closes the open sub-ticket of a ticket someone already closed", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005, CANCELED) }, backports: [[backport()]] });

    expect(await reconcile([alert()], cleanLine)).toEqual({ ...newCounts(), backportsClosed: 1 });
    expect(closedIds(mutations)).toEqual(["backport-id"]);
  });

  test("an open sub-ticket for an older line keeps its ticket open and is left alone", async () => {
    const older = backport({
      id: "older",
      identifier: "ENG-1900",
      title: "Backport to release/6.1: cross-spawn",
    });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[older]] });

    expect(await reconcile([alert()], cleanLine)).toEqual({ ...newCounts(), held: 1 });
    expect(mutations).toHaveLength(0);
  });

  test("a package the gate did not check keeps its open sub-ticket", async () => {
    const tar = backport({ title: "Backport to release/6.2: tar", parent: { id: "issue-777" } });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[tar]] });

    expect(await reconcile([alert({ state: "dismissed" })], cleanLine)).toEqual({
      ...newCounts(),
      closed: 1,
    });
    expect(closedIds(mutations)).toEqual(["issue-1005"]);
  });

  test.each([
    ["the gate is off", null, alert()],
    ["the alert was dismissed", releaseLine, alert({ state: "dismissed" })],
    ["the alert is medium", releaseLine, alert({ security_vulnerability: { severity: "medium" } })],
  ])("closes as before when %s", async (_name, line, input) => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) } });

    expect(await reconcile([input], line)).toEqual({ ...newCounts(), closed: 1 });
    expect(mutations).toEqual([
      { name: "SetIssueState", variables: { id: "issue-1005", stateId: "done-id" } },
    ]);
  });

  test("a ticket already closed with nothing to backport is left alone", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005, CANCELED) } });

    expect(await reconcile([alert()], cleanLine)).toEqual(newCounts());
    expect(mutations).toHaveLength(0);
  });

  test("a failed release-line read closes nothing and counts one failure", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) } });
    const counts = newCounts();

    await reconcileResolved(
      "key",
      [alert(), alert({ number: 1006, state: "dismissed" })],
      () => Promise.reject(new Error("GitHub API 503")),
      counts
    );

    expect(counts).toEqual({ ...newCounts(), failed: 1 });
    expect(mutations).toHaveLength(0);
  });

  test("a failed backport-ticket read closes nothing and counts one failure", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, failBackports: true });

    expect(await reconcile([alert(), alert({ number: 1006, state: "dismissed" })])).toEqual({
      ...newCounts(),
      failed: 1,
    });
    expect(mutations).toHaveLength(0);
  });

  test("a failed creation keeps the ticket open and is retried by the next run", async () => {
    stubLinear({ tickets: { 1005: ticket(1005) }, failCreate: true });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, failed: 1 });

    const retry = stubLinear({ tickets: { 1005: ticket(1005) } });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(retry)).toHaveLength(1);
  });

  test("a failed ticket lookup creates no backport for the package and closes nothing for that alert", async () => {
    const mutations = stubLinear({ tickets: { 1001: "fail", 1002: ticket(1002) } });

    const counts = await reconcile([alert({ number: 1001 }), alert({ number: 1002 })]);

    expect(counts).toEqual({ ...newCounts(), held: 1, failed: 1 });
    expect(mutations).toHaveLength(0);
  });

  test("without the line's backport label no sub-ticket is created; the run fails and retries", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      labels: [{ id: "x", team: { id: "another-team" } }],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, failed: 1 });
    expect(created(mutations)).toHaveLength(0);

    const retry = stubLinear({ tickets: { 1005: ticket(1005) } });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(retry)[0].labelIds).toHaveLength(3);
  });

  test("a deleted backport decides nothing: the alert gets a new one", async () => {
    const deleted = backport({ title: hazelTitle(1005), parent: { id: "issue-1005" }, trashed: true });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[deleted]] });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(mutations)).toHaveLength(1);
  });
});
