// The backport's dependence on Hazel's rating: held while a ticket is in Triage, `Needs Human` copied
// from the package's tickets, and the labels a dry run still checks.
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  alert,
  cleanLine,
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
