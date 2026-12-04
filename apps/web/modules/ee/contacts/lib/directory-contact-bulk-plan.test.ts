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
    new Set()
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
      new Set()
    );

    expect(attributeWritesOf(unchanged, keyIds, types).audit).toEqual({ created: [], updated: [] });
  });
});
