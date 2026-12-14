import { describe, expect, test } from "vitest";
import { compareCreatedAt, createdAtKeysetArgs } from "./created-at-keyset";

const at = new Date("2026-12-01T10:00:00.000Z");
const after = { createdAt: at, id: "clrow000000000000000000m" };

describe("createdAtKeysetArgs (ENG-7962)", () => {
  test("the first page has no position filter and orders by createdAt, then id", () => {
    expect(createdAtKeysetArgs({ take: 26, order: "desc", after: null })).toEqual({
      where: undefined,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 26,
    });
  });

  test("a newest-first page reads rows older than the position, or as old with a smaller id", () => {
    expect(createdAtKeysetArgs({ take: 26, order: "desc", after })).toEqual({
      where: { createdAt: { lte: at }, OR: [{ createdAt: { lt: at } }, { id: { lt: after.id } }] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 26,
    });
  });

  test("an oldest-first page reads rows newer than the position, or as new with a larger id", () => {
    expect(createdAtKeysetArgs({ take: 26, order: "asc", after })).toEqual({
      where: { createdAt: { gte: at }, OR: [{ createdAt: { gt: at } }, { id: { gt: after.id } }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 26,
    });
  });
});

describe("compareCreatedAt (ENG-7962)", () => {
  const older = { createdAt: new Date("2026-12-01T09:00:00.000Z"), id: "z" };
  const tieA = { createdAt: at, id: "a" };
  const tieB = { createdAt: at, id: "b" };

  test("newest first, ties broken by the larger id first", () => {
    expect([older, tieA, tieB].sort(compareCreatedAt("desc"))).toEqual([tieB, tieA, older]);
  });

  test("oldest first is the exact reverse", () => {
    expect([tieB, older, tieA].sort(compareCreatedAt("asc"))).toEqual([older, tieA, tieB]);
  });

  test("a row equals itself", () => {
    expect(compareCreatedAt("desc")(tieA, { ...tieA })).toBe(0);
  });
});
