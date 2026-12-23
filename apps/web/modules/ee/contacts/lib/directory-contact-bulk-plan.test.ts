import { describe, expect, test, vi } from "vitest";
import { type TExistingContact, attributeWritesOf, planRows } from "./directory-contact-bulk-plan";
import type { TBulkContactRow } from "./directory-contact-bulk-upsert";

vi.mock("server-only", () => ({}));

const row = (attributes: Record<string, string>): TBulkContactRow => ({
  attributes: Object.entries(attributes).map(([key, value]) => ({ attributeKey: { key }, value })),
});

const contact = (id: string, attributes: Record<string, string>): TExistingContact => ({
  id,
  attributes: Object.entries(attributes).map(([key, value]) => ({
    id: `${id}-${key}`,
    attributeKey: { key },
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    value,
  })),
});

const keyIds = new Map([
  ["email", "k-email"],
  ["plan", "k-plan"],
  ["seats", "k-seats"],
  ["userId", "k-userId"],
]);
const types = new Map([["seats", "number" as const]]);

describe("attributeWritesOf", () => {
  const existing = contact("c-old", { email: "a@x.io", plan: "free" });
  const plan = planRows(
    [row({ email: "a@x.io", plan: "pro", seats: "05" }), row({ email: "b@x.io", seats: "3" })],
    "email",
    new Map([["a@x.io", [existing]]]),
    new Set(),
    types
  );
  const createdId = plan.creates[0].contactId;
  const { rows, audit } = attributeWritesOf(plan, keyIds, types);

  test("audits each updated contact's changed keys, with the value each replaced, as stored", () => {
    expect(audit.updated).toEqual([
      {
        contactId: "c-old",
        changes: [
          { key: "plan", from: "free", to: "pro" },
          { key: "seats", from: null, to: "5" },
        ],
      },
    ]);
  });

  test("audits each created contact with every value it was created with", () => {
    expect(audit.created).toEqual([{ contactId: createdId, values: { email: "b@x.io", seats: "3" } }]);
  });

  test("writes the audited values, keeping the id and createdAt of a row it replaces", () => {
    expect(rows.find((r) => r.contactId === "c-old" && r.attributeKeyId === "k-plan")).toMatchObject({
      id: "c-old-plan",
      createdAt: new Date("2025-01-01T00:00:00.000Z"),
      value: "pro",
    });
    expect(rows.find((r) => r.contactId === "c-old" && r.attributeKeyId === "k-seats")).toMatchObject({
      value: "5",
      valueNumber: 5,
    });
    expect(rows).toHaveLength(4);
  });

  test("audits nothing for a matched row that changes no value", () => {
    const unchanged = planRows(
      [row({ email: "a@x.io", plan: "free" })],
      "email",
      new Map([["a@x.io", [existing]]]),
      new Set(),
      types
    );

    expect(attributeWritesOf(unchanged, keyIds, types).audit).toEqual({ created: [], updated: [] });
  });

  test.each([
    { sent: "01", updates: [] },
    { sent: "1", updates: [] },
    { sent: "2", updates: [{ key: "seats", from: "1", to: "2" }] },
  ])("compares a number key's $sent with the stored value as it would be stored", ({ sent, updates }) => {
    const withSeats = contact("c-seats", { email: "s@x.io", seats: "1" });
    const replay = planRows(
      [row({ email: "s@x.io", seats: sent })],
      "email",
      new Map([["s@x.io", [withSeats]]]),
      new Set(),
      types
    );

    const writes = attributeWritesOf(replay, keyIds, types);
    expect(writes.rows).toHaveLength(updates.length);
    expect(writes.audit.updated).toEqual(
      updates.length === 0 ? [] : [{ contactId: "c-seats", changes: updates }]
    );
  });
});

describe("blank values", () => {
  test("stores a blank value on a number key as blank text, not as 0", () => {
    const existing = contact("c-old", { email: "a@x.io", seats: "7" });
    const plan = planRows(
      [row({ email: "a@x.io", seats: "" })],
      "email",
      new Map([["a@x.io", [existing]]]),
      new Set(),
      types
    );
    const { rows } = attributeWritesOf(plan, keyIds, types);

    expect(rows.find((r) => r.attributeKeyId === "k-seats")).toMatchObject({
      value: "",
      valueNumber: null,
      valueDate: null,
    });
  });

  test("never counts a blank userId as taken, even when another contact holds a blank one", () => {
    const plan = planRows([row({ email: "new@x.io", userId: "" })], "email", new Map(), new Set([""]), types);

    expect(plan.outcomes).toEqual([{ status: "created", contactId: expect.any(String) }]);
  });
});

// ENG-1744: a value is stored cut to 500 characters. One stored before the cap, sent back as it is, is left
// alone rather than rewritten truncated; a changed one is stored truncated.
describe("values past the 500-character cap", () => {
  const long = "l".repeat(600);
  const stored = contact("c-long", { email: "l@x.io", plan: long });
  const writesFor = (plan: string) =>
    attributeWritesOf(
      planRows([row({ email: "l@x.io", plan })], "email", new Map([["l@x.io", [stored]]]), new Set(), types),
      keyIds,
      types
    );

  test("leaves an overlong value stored before the cap, sent back unchanged", () => {
    expect(writesFor(long).rows).toEqual([]);
  });

  test("stores a changed overlong value truncated to 500 characters", () => {
    const changed = "m".repeat(600);
    expect(writesFor(changed).rows).toEqual([expect.objectContaining({ value: "m".repeat(500) })]);
  });
});
