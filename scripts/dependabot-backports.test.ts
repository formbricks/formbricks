// The backport's dependence on Hazel's rating: held while a ticket is in Triage, `Needs Human` copied
// from the package's tickets, and the labels a dry run still checks.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  alert,
  backport,
  cleanLine,
  closedIds,
  created,
  newCounts,
  reconcile,
  releaseLine,
  stubLinear,
  ticket,
} from "./dependabot-to-linear.fixtures";

describe("the backport follows Hazel's rating", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("a parent still in Triage holds its tickets and gets its backport once rated", async () => {
    const triage = ticket(1005, { id: "tr", name: "Triage", type: "triage" });
    const mutations = stubLinear({ tickets: { 1005: triage } });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1 });
    expect(mutations).toHaveLength(0);

    const rated = stubLinear({ tickets: { 1005: ticket(1005) } });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(rated)).toHaveLength(1);
  });

  test("a ticket in Triage holds the package's backport, even when it is not the parent", async () => {
    const triage = ticket(1006, { id: "tr", name: "Triage", type: "triage" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005), 1006: triage } });

    expect(await reconcile([alert(), alert({ number: 1006 })])).toEqual({ ...newCounts(), held: 2 });
    expect(mutations).toHaveLength(0);
  });

  test("Needs Human on any of the package's tickets is copied, and only then", async () => {
    const flagged = { ...ticket(1006), labels: { nodes: [{ name: "Needs Human" }] } };
    const mutations = stubLinear({ tickets: { 1005: ticket(1005), 1006: flagged } });
    await reconcile([alert(), alert({ number: 1006 })]);
    expect(created(mutations)[0]).toMatchObject({ parentId: "issue-1005" });
    expect(created(mutations)[0].labelIds).toContain("label-id:Needs Human");

    const unflagged = stubLinear({ tickets: { 1005: ticket(1005) } });
    await reconcile([alert()]);
    expect(created(unflagged)[0].labelIds).not.toContain("label-id:Needs Human");
  });

  test("Needs Human missing in Linear, or a ticket's labels not read, fails the backport", async () => {
    const flagged = { ...ticket(1005), labels: { nodes: [{ name: "Needs Human" }] } };
    const missing = stubLinear({ tickets: { 1005: flagged }, missingLabels: ["Needs Human"] });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, failed: 1 });
    expect(created(missing)).toHaveLength(0);

    const unread = stubLinear({ tickets: { 1005: { ...ticket(1005), labels: undefined } } });
    expect(await reconcile([alert()])).toEqual({ ...newCounts(), held: 1, failed: 1 });
    expect(created(unread)).toHaveLength(0);
  });

  test("a dry run writes nothing but still fails on a missing Needs Human label", async () => {
    const dry = stubLinear({ tickets: { 1005: ticket(1005), 1100: ticket(1100) } });
    const counts = await reconcile([alert(), alert({ number: 1100 })], cleanLine, { dryRun: true });
    expect(counts).toEqual({ ...newCounts(), closed: 2 });
    expect(await reconcile([alert()], releaseLine, { dryRun: true })).toEqual({
      ...newCounts(),
      held: 1,
      backportsOpened: 1,
    });
    expect(dry).toHaveLength(0);

    const flagged = { ...ticket(1005), labels: { nodes: [{ name: "Needs Human" }] } };
    const missing = stubLinear({ tickets: { 1005: flagged }, missingLabels: ["Needs Human"] });
    expect(await reconcile([alert()], releaseLine, { dryRun: true })).toEqual({
      ...newCounts(),
      held: 1,
      failed: 1,
    });
    expect(missing).toHaveLength(0);
  });
});

describe("the gate acts only on what it checked", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("an older branch read failure is counted and named, and the deployed line still gates", async () => {
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) } });

    expect(await reconcile([alert()], { ...releaseLine, olderUnread: ["release/6.1"] })).toEqual({
      ...newCounts(),
      held: 1,
      backportsOpened: 1,
      failed: 1,
    });
    expect(created(mutations)[0].description).toContain(
      "**Older supported lines not read when this ticket was created:** `release/6.1`"
    );
  });

  test("a clean line keeps a backport that also covers an alert this run did not check", async () => {
    // #1006 reopened on GitHub, so only #1005 is checked: the line being clean for it says nothing of #1006.
    const shared = backport({ description: "- **Dependabot alerts:** #1005, #1006" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[shared]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    expect(await reconcile([alert()], cleanLine)).toEqual({ ...newCounts(), held: 1 });
    expect(closedIds(mutations)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("keep   ENG-2000"));
    log.mockRestore();

    const both = stubLinear({ tickets: { 1005: ticket(1005), 1006: ticket(1006) }, backports: [[shared]] });
    const counts = await reconcile([alert(), alert({ number: 1006 })], cleanLine);
    expect(counts).toEqual({ ...newCounts(), closed: 2, backportsClosed: 1 });
    expect(closedIds(both)[0]).toBe("backport-id");
  });

  test("an open backport someone archived reads as canceled: no hold, no second backport", async () => {
    const archived = backport({ archivedAt: "2026-12-01T00:00:00.000Z" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[archived]] });

    expect(await reconcile([alert()])).toEqual({ ...newCounts(), closed: 1 });
    expect(created(mutations)).toHaveLength(0);
    expect(closedIds(mutations)).toEqual(["issue-1005"]);
  });

  test("an open backport holding an alert it does not list says so", async () => {
    stubLinear({ tickets: { 1005: ticket(1005), 1006: ticket(1006) }, backports: [[backport()]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    expect(await reconcile([alert(), alert({ number: 1006 })])).toEqual({ ...newCounts(), held: 2 });
    expect(log).toHaveBeenCalledWith("warn   ENG-2000 holds #1006 too, which it does not list");
    log.mockRestore();
  });
});
