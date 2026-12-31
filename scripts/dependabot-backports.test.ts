import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CANCELED,
  alert,
  backport,
  cleanLine,
  closedIds,
  created,
  newCounts,
  reconcile,
  stubLinear,
  ticket,
} from "./dependabot-to-linear.fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const dompurify = (range: string) =>
  alert({
    number: 1100,
    dependency: {
      scope: "runtime",
      manifest_path: "pnpm-lock.yaml",
      package: { name: "dompurify", ecosystem: "npm" },
    },
    security_vulnerability: {
      severity: "high",
      vulnerable_version_range: range,
      first_patched_version: { identifier: "9.0.0" },
    },
  });
const warnings = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith("::warning::"));

describe("the gate acts only on what it checked", () => {
  test("a clean line keeps a backport that also covers an alert this run did not check", async () => {
    const both = backport({ description: "- **Dependabot alerts:** #1005, #1200" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[both]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const counts = await reconcile([alert()], cleanLine);

    expect(closedIds(mutations)).not.toContain("backport-id");
    expect(counts.backportsClosed).toBe(0);
    expect(warnings(log)).toEqual([
      expect.stringMatching(/^::warning::ENG-2000 kept open: .* also covers #1200, not checked clean/),
    ]);
  });

  test("a backport covering two packages closes only once both are checked clean", async () => {
    const both = backport({ description: "- **Dependabot alerts:** #1005, #1100" });
    const tickets = { 1005: ticket(1005), 1100: ticket(1100) };
    vi.spyOn(console, "log").mockImplementation(() => {});

    // dompurify 3.5.0 is still vulnerable: the line being clean for cross-spawn does not close it.
    const vulnerable = stubLinear({ tickets, backports: [[{ ...both }]] });
    expect(await reconcile([alert(), dompurify("< 3.6.0")], cleanLine)).toEqual({ ...newCounts(), held: 2 });
    expect(closedIds(vulnerable)).toEqual([]);

    const clean = stubLinear({ tickets, backports: [[{ ...both }]] });
    const counts = await reconcile([alert(), dompurify("< 3.1.0")], cleanLine);
    expect(counts).toEqual({ ...newCounts(), closed: 2, backportsClosed: 1 });
    expect(closedIds(clean)[0]).toBe("backport-id");
  });

  test("an archived open backport holds nothing, so a still-vulnerable line gets a new one", async () => {
    const archived = backport({ archivedAt: "2026-12-01T00:00:00Z" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[archived]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const counts = await reconcile([alert()]);

    expect(counts).toEqual({ ...newCounts(), held: 1, backportsOpened: 1 });
    expect(created(mutations)).toHaveLength(1);
    expect(warnings(log)).toEqual(["::warning::ENG-2000 is archived while Todo; ignored"]);
  });

  test("an archived canceled backport still counts as the decision to leave the line as it is", async () => {
    const archived = backport({ state: CANCELED, archivedAt: "2026-12-01T00:00:00Z" });
    const mutations = stubLinear({ tickets: { 1005: ticket(1005) }, backports: [[archived]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const counts = await reconcile([alert()]);

    expect(counts).toEqual({ ...newCounts(), closed: 1 });
    expect(created(mutations)).toEqual([]);
    expect(warnings(log)).toEqual([]);
  });

  test("an open backport holding an alert it does not list says so", async () => {
    const tickets = { 1005: ticket(1005), 1006: ticket(1006) };
    const mutations = stubLinear({ tickets, backports: [[backport()]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const counts = await reconcile([alert(), alert({ number: 1006 })]);

    expect(counts).toEqual({ ...newCounts(), held: 2 });
    expect(created(mutations)).toEqual([]);
    expect(warnings(log)).toEqual(["::warning::ENG-2000 holds #1006 too, which no open backport lists"]);
  });

  test("an alert another open backport lists is held by that one, without a warning", async () => {
    const tickets = { 1005: ticket(1005), 1006: ticket(1006) };
    const second = backport({
      id: "b2",
      identifier: "ENG-2001",
      description: "- **Dependabot alerts:** #1006",
      parent: { id: "issue-1006" },
    });
    stubLinear({ tickets, backports: [[backport(), second]] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    expect(await reconcile([alert(), alert({ number: 1006 })])).toEqual({ ...newCounts(), held: 2 });
    expect(warnings(log)).toEqual([]);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines.filter((line) => line.includes("ENG-2000"))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("ENG-2001"))).toHaveLength(1);
  });
});
