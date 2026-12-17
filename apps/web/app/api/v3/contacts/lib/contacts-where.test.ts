import { describe, expect, test } from "vitest";
import {
  buildAttributeFilterCondition,
  buildV3ContactsCursorWhere,
  buildV3ContactsOrderBy,
  buildV3ContactsWhere,
} from "./contacts-where";
import type { TV3ContactAttributeFilter } from "./parse-v3-contacts-list-query";

const contactDirectoryId = "clcd0000000000000000000001";
const directoryScope = { directoryId: contactDirectoryId };
const attributeKeyId = "clak0000000000000000000001";

const str = (operator: string, values: string[] = ["Pro"]) =>
  ({ key: "plan", attributeKeyId, dataType: "string", operator, values }) as TV3ContactAttributeFilter;
const num = (operator: string, values: number[] = [5]) =>
  ({ key: "seats", attributeKeyId, dataType: "number", operator, values }) as TV3ContactAttributeFilter;
const date = (operator: string, values: Date[] = [new Date("2026-01-01T00:00:00.000Z")]) =>
  ({ key: "renewal", attributeKeyId, dataType: "date", operator, values }) as TV3ContactAttributeFilter;

const some = (condition: object) => ({ attributes: { some: { attributeKeyId, ...condition } } });

describe("buildAttributeFilterCondition — string", () => {
  test.each([
    ["in", str("in", ["Pro", "Team"]), some({ value: { in: ["Pro", "Team"], mode: "insensitive" } })],
    ["eq", str("eq"), some({ value: { equals: "Pro", mode: "insensitive" } })],
    [
      "ne",
      str("ne"),
      some({ AND: [{ value: { not: "" } }, { NOT: { value: { equals: "Pro", mode: "insensitive" } } }] }),
    ],
    ["contains", str("contains"), some({ value: { contains: "Pro", mode: "insensitive" } })],
    [
      "notContains",
      str("notContains"),
      some({ AND: [{ value: { not: "" } }, { NOT: { value: { contains: "Pro", mode: "insensitive" } } }] }),
    ],
    ["startsWith", str("startsWith"), some({ value: { startsWith: "Pro", mode: "insensitive" } })],
    ["endsWith", str("endsWith"), some({ value: { endsWith: "Pro", mode: "insensitive" } })],
    ["isSet", str("isSet", []), some({ value: { not: "" } })],
    ["isNotSet", str("isNotSet", []), { attributes: { none: { attributeKeyId, value: { not: "" } } } }],
  ])("%s", (_label, filter, expected) => {
    expect(buildAttributeFilterCondition(filter)).toEqual(expected);
  });

  test("ANDs one condition per value of a repeated operator", () => {
    expect(buildAttributeFilterCondition(str("contains", ["a", "b"]))).toEqual({
      AND: [
        some({ value: { contains: "a", mode: "insensitive" } }),
        some({ value: { contains: "b", mode: "insensitive" } }),
      ],
    });
  });

  test("escapes LIKE wildcards in pattern operators", () => {
    expect(buildAttributeFilterCondition(str("contains", ["50%_off"]))).toEqual(
      some({ value: { contains: String.raw`50\%\_off`, mode: "insensitive" } })
    );
  });
});

describe("buildAttributeFilterCondition — number", () => {
  test.each([
    ["in", num("in", [1, 2]), some({ valueNumber: { in: [1, 2] } })],
    ["eq", num("eq"), some({ valueNumber: { equals: 5 } })],
    [
      "ne",
      num("ne"),
      some({ AND: [{ valueNumber: { not: null } }, { NOT: { valueNumber: { equals: 5 } } }] }),
    ],
    ["gt", num("gt"), some({ valueNumber: { gt: 5 } })],
    ["gte", num("gte"), some({ valueNumber: { gte: 5 } })],
    ["lt", num("lt"), some({ valueNumber: { lt: 5 } })],
    ["lte", num("lte"), some({ valueNumber: { lte: 5 } })],
    ["isSet", num("isSet", []), some({ valueNumber: { not: null } })],
    [
      "isNotSet",
      num("isNotSet", []),
      { attributes: { none: { attributeKeyId, valueNumber: { not: null } } } },
    ],
  ])("%s", (_label, filter, expected) => {
    expect(buildAttributeFilterCondition(filter)).toEqual(expected);
  });
});

describe("buildAttributeFilterCondition — date", () => {
  const value = new Date("2026-01-01T00:00:00.000Z");
  test.each([
    ["gte", date("gte"), some({ valueDate: { gte: value } })],
    ["lte", date("lte"), some({ valueDate: { lte: value } })],
    ["isSet", date("isSet", []), some({ valueDate: { not: null } })],
    [
      "isNotSet",
      date("isNotSet", []),
      { attributes: { none: { attributeKeyId, valueDate: { not: null } } } },
    ],
  ])("%s", (_label, filter, expected) => {
    expect(buildAttributeFilterCondition(filter)).toEqual(expected);
  });
});

describe("buildAttributeFilterCondition — outside the parsed shape", () => {
  // The query parser never produces these; the builder refuses them rather than filtering on nothing.
  test("throws on a date operator it does not know", () => {
    expect(() => buildAttributeFilterCondition(date("contains"))).toThrow(
      "Unhandled attribute filter operator"
    );
  });

  test("throws on a data type it does not know", () => {
    const filter = { ...str("isSet", []), dataType: "boolean" } as unknown as TV3ContactAttributeFilter;
    expect(() => buildAttributeFilterCondition(filter)).toThrow("Unhandled attribute data type");
  });
});

describe("buildV3ContactsWhere", () => {
  // A contact is the directory's whichever linked workspace created it; the contact's own
  // `workspaceId` is never the filter.
  test("is the directory scope alone without filters", () => {
    expect(buildV3ContactsWhere({ contactDirectoryId, filters: [] })).toEqual(directoryScope);
  });

  test("keeps today's search semantics and ANDs every filter under the directory scope", () => {
    const createdAtGte = new Date("2026-01-01T00:00:00.000Z");
    const where = buildV3ContactsWhere({
      contactDirectoryId,
      search: "ada",
      createdAtGte,
      filters: [str("eq"), num("gt")],
    });

    expect(where).toEqual({
      ...directoryScope,
      OR: [
        { attributes: { some: { value: { contains: "ada", mode: "insensitive" } } } },
        { id: { contains: "ada", mode: "insensitive" } },
      ],
      AND: [
        some({ value: { equals: "Pro", mode: "insensitive" } }),
        some({ valueNumber: { gt: 5 } }),
        { createdAt: { gte: createdAtGte } },
      ],
    });
  });

  test("escapes LIKE wildcards in the search so `%` does not match every contact", () => {
    const where = buildV3ContactsWhere({ contactDirectoryId, search: "50%_off", filters: [] });

    expect(where.OR).toEqual([
      { attributes: { some: { value: { contains: String.raw`50\%\_off`, mode: "insensitive" } } } },
      { id: { contains: String.raw`50\%\_off`, mode: "insensitive" } },
    ]);
  });
});

describe("keyset helpers", () => {
  const cursor = { value: "2026-01-01T00:00:00.000Z", id: "clct0000000000000000000001" };
  const at = new Date(cursor.value);

  test("newest-first walks backwards on (createdAt, id)", () => {
    expect(buildV3ContactsOrderBy("-createdAt")).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(buildV3ContactsCursorWhere(cursor, "-createdAt")).toEqual({
      createdAt: { lte: at },
      OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: cursor.id } }],
    });
  });

  test("oldest-first walks forwards on (createdAt, id)", () => {
    expect(buildV3ContactsOrderBy("createdAt")).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(buildV3ContactsCursorWhere(cursor, "createdAt")).toEqual({
      createdAt: { gte: at },
      OR: [{ createdAt: { gt: at } }, { createdAt: at, id: { gt: cursor.id } }],
    });
  });
});
