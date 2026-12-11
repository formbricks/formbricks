import { describe, expect, test } from "vitest";
import { InvalidInputError } from "@formbricks/types/errors";
import {
  MAX_SORT_CURSOR_VALUE_LENGTH,
  buildSortCursorPage,
  decodeSortCursor,
  encodeSortCursor,
  pageBySortCursor,
} from "./sort-cursor";

const expected = { kind: "segments", sortBy: "name", fp: "fingerprint00000" };
const token = encodeSortCursor({ ...expected, value: "Beta", id: "clsg0000000000000000000002" });

describe("sort cursor", () => {
  test("round-trips a string sort value", () => {
    expect(decodeSortCursor(token, expected)).toEqual({
      version: 1,
      ...expected,
      value: "Beta",
      id: "clsg0000000000000000000002",
    });
  });

  test.each([
    ["garbage", "%%%%"],
    ["a re-spelled token", `${token}=`],
    ["an oversized token", "a".repeat(4096)],
  ])("rejects %s", (_label, raw) => {
    expect(() => decodeSortCursor(raw, expected)).toThrow(InvalidInputError);
  });

  test("rejects a cursor from another collection, sort or filter set", () => {
    expect(() => decodeSortCursor(token, { ...expected, kind: "contacts" })).toThrow(
      "The cursor is invalid."
    );
    expect(() => decodeSortCursor(token, { ...expected, sortBy: "-updatedAt" })).toThrow(
      "The cursor does not match the requested sort order."
    );
    expect(() => decodeSortCursor(token, { ...expected, fp: "otherfingerprint" })).toThrow(
      "The cursor was issued for a different filter set."
    );
  });

  test("builds the next cursor only when an extra row exists", () => {
    const rows = [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta" },
      { id: "c", title: "Gamma" },
    ];
    const sortValue = (row: { title: string }) => row.title;

    const more = buildSortCursorPage({ rows, limit: 2, ...expected, sortValue });
    expect(more.page.map((row) => row.id)).toEqual(["a", "b"]);
    expect(decodeSortCursor(more.nextCursor as string, expected)).toMatchObject({ value: "Beta", id: "b" });

    const last = buildSortCursorPage({ rows, limit: 3, ...expected, sortValue });
    expect(last.page).toHaveLength(3);
    expect(last.nextCursor).toBeNull();
  });

  test("leaves out a sort value too long to carry, and the token still decodes", () => {
    const long = "x".repeat(MAX_SORT_CURSOR_VALUE_LENGTH + 1);
    const rows = [
      { id: "a", title: long },
      { id: "b", title: "Beta" },
    ];

    const { nextCursor } = buildSortCursorPage({
      rows,
      limit: 1,
      ...expected,
      sortValue: (row) => row.title,
    });

    expect(decodeSortCursor(nextCursor as string, expected)).toMatchObject({ value: null, id: "a" });
  });

  test.each([
    ["500 CJK characters", "中".repeat(500)],
    ["255 JSON-escaped control characters", "\u0001".repeat(255)],
  ])("leaves out %s whose token would overflow, and the token still decodes", (_label, value) => {
    expect(value.length).toBeLessThanOrEqual(MAX_SORT_CURSOR_VALUE_LENGTH);
    const rows = [
      { id: "a", title: value },
      { id: "b", title: "Beta" },
    ];

    const { nextCursor } = buildSortCursorPage({
      rows,
      limit: 1,
      ...expected,
      sortValue: (row) => row.title,
    });

    expect(decodeSortCursor(nextCursor as string, expected)).toMatchObject({ value: null, id: "a" });
  });
});

describe("pageBySortCursor (a whole collection already in memory)", () => {
  const rows = [
    { id: "id3", name: "gamma" },
    { id: "id1", name: "alpha" },
    { id: "id4", name: "beta" },
    { id: "id2", name: "beta" },
  ];
  const options = {
    kind: "things",
    sortBy: "name",
    fp: "fingerprint00000",
    sortValue: (row: { name: string }) => row.name,
  };

  test("sorts by the value then the id, and walks every row once across pages", () => {
    const first = pageBySortCursor(rows, { ...options, limit: 2 });
    expect(first.page.map((row) => row.id)).toEqual(["id1", "id2"]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = pageBySortCursor(rows, { ...options, limit: 2, cursor: first.nextCursor! });
    expect(second.page.map((row) => row.id)).toEqual(["id4", "id3"]);
    expect(second.nextCursor).toBeNull();
  });

  test("walks descending when asked", () => {
    const page = pageBySortCursor(rows, { ...options, limit: 10, direction: -1 });
    expect(page.page.map((row) => row.id)).toEqual(["id3", "id4", "id2", "id1"]);
  });

  test("keeps its place when the cursor's row is gone", () => {
    const first = pageBySortCursor(rows, { ...options, limit: 2 });
    const withoutAnchor = rows.filter((row) => row.id !== "id2");
    expect(
      pageBySortCursor(withoutAnchor, { ...options, limit: 2, cursor: first.nextCursor! }).page.map(
        (row) => row.id
      )
    ).toEqual(["id4", "id3"]);
  });

  test("re-reads a value too long for the token from its row, and refuses it once that row is gone", () => {
    const long = "x".repeat(MAX_SORT_CURSOR_VALUE_LENGTH + 1);
    const longRows = [
      { id: "id1", name: long },
      { id: "id2", name: `${long}y` },
    ];
    const first = pageBySortCursor(longRows, { ...options, limit: 1 });
    expect(pageBySortCursor(longRows, { ...options, limit: 1, cursor: first.nextCursor! }).page).toEqual([
      longRows[1],
    ]);
    expect(() =>
      pageBySortCursor([longRows[1]], { ...options, limit: 1, cursor: first.nextCursor! })
    ).toThrow(InvalidInputError);
  });

  test("reaches page 2 past a value whose token would overflow", () => {
    const wide = [
      { id: "id1", name: "中".repeat(500) },
      { id: "id2", name: "中".repeat(501) },
    ];
    const first = pageBySortCursor(wide, { ...options, limit: 1 });
    expect(first.page).toEqual([wide[0]]);
    const second = pageBySortCursor(wide, { ...options, limit: 1, cursor: first.nextCursor! });
    expect(second.page).toEqual([wide[1]]);
    expect(second.nextCursor).toBeNull();
  });

  test("refuses a cursor bound to another filter set", () => {
    const first = pageBySortCursor(rows, { ...options, limit: 1 });
    expect(() =>
      pageBySortCursor(rows, { ...options, fp: "otherfingerprint", limit: 1, cursor: first.nextCursor! })
    ).toThrow(InvalidInputError);
  });

  test("uses a caller's decoder in place of the sort-cursor one", () => {
    const page = pageBySortCursor(rows, {
      ...options,
      limit: 10,
      cursor: "legacy",
      decodeCursor: () => ({ value: "beta", id: "id2" }),
    });
    expect(page.page.map((row) => row.id)).toEqual(["id4", "id3"]);
  });
});
