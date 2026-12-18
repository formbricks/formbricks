import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CANCELED,
  DONE,
  alert,
  backport,
  cleanLine,
  closedIds,
  created,
  hazelTitle,
  json,
  newCounts,
  reconcile,
  releaseLine,
  stubLinear,
  ticket,
  withOlder,
} from "./dependabot-to-linear.fixtures";
import {
  LINEAR_TODO_STATE_ID,
  fetchAllAlerts,
  loadTicketIndex,
  reconcileResolved,
} from "./dependabot-to-linear.mjs";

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
      labelIds: ["label-id:security", "label-id:Critical"],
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

  test("a sub-ticket a person canceled is not recreated, and the tickets it held close", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [[backport({ state: CANCELED })]],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), closed: 1 });
    expect(mutations.map((m) => m.name)).toEqual(["SetIssueState"]);
    expect(closedIds(mutations)).toEqual(["issue-1005"]);
  });

  test("a Done sub-ticket whose fix did not reach the line gets a new one, and the ticket stays open", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005) },
      backports: [[backport({ state: DONE })]],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(mutations.map((m) => m.name)).toEqual(["CreateIssue"]);
    expect(created(mutations)[0]).toMatchObject({ parentId: "issue-1005" });
    expect(String(created(mutations)[0].description)).toContain("- **Replaces:** ENG-2000, closed as Done");
  });

  test("a closed sub-ticket for older alerts does not cover a new advisory on the same package", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005), 1100: ticket(1100) },
      backports: [[backport({ state: CANCELED })]],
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
    expect(input.labelIds).toContain("label-id:Needs Human");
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

  test("a failed ticket index read creates no backport and closes nothing", async () => {
    const mutations = stubLinear({ tickets: { 1001: "fail", 1002: ticket(1002) } });

    const counts = await reconcile([alert({ number: 1001 }), alert({ number: 1002 })]);

    expect(counts).toEqual({ ...newCounts(), failed: 1 });
    expect(mutations).toHaveLength(0);
  });

  test("no per-release label: the line is the title's, and no backport-X.Y label is read or set", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, missingLabels: ["backport-6.2"] });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    const [input] = created(mutations);
    expect(input.title).toBe(hazelTitle(1005));
    expect(input.labelIds).toEqual(["label-id:security", "label-id:Critical"]);
    const bodies = vi.mocked(fetch).mock.calls.map(([, init]) => (init?.body as string) ?? "");
    expect(bodies.some((body) => body.includes("backport-"))).toBe(false);
  });

  test("a Needs Human label of another team only: no sub-ticket, the run fails and retries", async () => {
    const flagged = { ...ticket(1005), labels: { nodes: [{ name: "Needs Human" }] } };
    const mutations = stubLinear({
      tickets: { 1005: flagged },
      labels: [{ id: "x", team: { id: "another-team" } }],
    });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, failed: 1 });
    expect(created(mutations)).toHaveLength(0);

    const retry = stubLinear({ tickets: { 1005: flagged } });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(retry)[0].labelIds).toContain("label-id:Needs Human");
  });

  test("a deleted backport decides nothing", async () => {
    const deleted = backport({ title: hazelTitle(1005), parent: { id: "issue-1005" }, trashed: true });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[deleted]] });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(mutations)).toHaveLength(1);
  });

  test("the backport names older supported lines still in range, as information only", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) } });

    await reconcile([alert()], withOlder(["release/6.1", "7.0.6"], ["release/6.0", "7.1.2"]));

    const { description } = created(mutations)[0];
    expect(description).toContain(
      "Still in range on older supported lines (information only; no sub-ticket):"
    );
    expect(description).toContain("`release/6.1` (`7.0.6`)");
    expect(description).not.toContain("release/6.0");
  });

  test("an older branch read failure is counted, and the deployed line still gates", async () => {
    stubLinear({ tickets: { 1005: ticket(1005) } });

    expect(await reconcile([alert()], { ...releaseLine, olderFailed: 1 })).toEqual({
      ...newCounts(),
      held: 1,
      backportsOpened: 1,
      failed: 1,
    });
  });

  test("a dry run writes nothing and logs every write it would make", async () => {
    const mutations = stubLinear({
      tickets: { 1005: ticket(1005), 1009: ticket(1009) },
      backports: [[]],
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const counts = newCounts();

    await reconcileResolved(
      "key",
      [alert(), alert({ number: 1009, state: "dismissed" })],
      async () => releaseLine,
      counts,
      { dryRun: true }
    );

    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    expect(counts).toEqual({ ...newCounts(), closed: 1, held: 1, backportsOpened: 1 });
    expect(mutations).toHaveLength(0);
    expect(
      lines.some((line) => line.startsWith("would create backport") && line.includes("[priority 1]"))
    ).toBe(true);
    expect(lines.some((line) => line.startsWith("would close [Dependabot #1009]"))).toBe(true);
  });

  test("an alert walk whose Link header never ends stops at the page cap", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response("[]", {
          headers: {
            link: '<https://api.github.com/repos/formbricks/hub/dependabot/alerts?page=2>; rel="next"',
          },
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchAllAlerts("formbricks/hub", "token")).rejects.toThrow("more than 100 pages");
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  test("a ticket index whose cursor never ends stops at the page cap", async () => {
    const fetchMock = vi.fn(async () =>
      json({ data: { issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: "same" } } } })
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(loadTicketIndex("lin", "[Dependabot #")).rejects.toThrow("more than 100 pages");
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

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
    expect(index.get("[Dependabot ee#1]")?.title).toBe("[Dependabot ee#1] ws");
  });
});
