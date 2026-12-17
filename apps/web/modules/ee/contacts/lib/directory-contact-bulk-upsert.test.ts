import { describe, expect, test, vi } from "vitest";
import { type TBulkContactRow, findBulkContactRowsRefusal } from "./directory-contact-bulk-upsert";

vi.mock("server-only", () => ({}));

const row = (attributes: Record<string, string>): TBulkContactRow => ({
  attributes: Object.entries(attributes).map(([key, value]) => ({ attributeKey: { key }, value })),
});

describe("findBulkContactRowsRefusal", () => {
  test("passes distinct rows that all carry the matching key", () => {
    expect(
      findBulkContactRowsRefusal(
        [
          row({ email: "a@x.io", userId: "u1" }),
          row({ email: "b@x.io" }),
          row({ email: "c@x.io", userId: "" }),
        ],
        "email"
      )
    ).toBeNull();
  });

  test("names every row without the matching key's value, empty included", () => {
    expect(
      findBulkContactRowsRefusal([row({ email: "a@x.io" }), row({ plan: "x" }), row({ email: "" })], "email")
    ).toEqual({ reason: "identity_required", key: "email", indices: [1, 2] });
  });

  test("names every row after the first repeating the matching key's value", () => {
    expect(
      findBulkContactRowsRefusal(
        [row({ userId: "u" }), row({ userId: "v" }), row({ userId: "u" }), row({ userId: "u" })],
        "userId"
      )
    ).toEqual({ reason: "duplicate_values", key: "userId", indices: [2, 3] });
  });

  test("refuses a repeated value of the other unique key, ignoring empty ones", () => {
    expect(
      findBulkContactRowsRefusal(
        [
          row({ email: "a@x.io", userId: "" }),
          row({ email: "b@x.io", userId: "" }),
          row({ email: "c@x.io", userId: "same" }),
          row({ email: "d@x.io", userId: "same" }),
        ],
        "email"
      )
    ).toEqual({ reason: "duplicate_values", key: "userId", indices: [3] });
  });
});
