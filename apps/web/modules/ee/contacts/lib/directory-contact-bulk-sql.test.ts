import { describe, expect, test, vi } from "vitest";
import type { Prisma } from "@formbricks/database/prisma";
import { type TAttributeKeyUpsert, upsertAttributeKeysInBatches } from "./directory-contact-bulk-sql";

vi.mock("server-only", () => ({}));

const upsert = (key: string): TAttributeKeyUpsert => ({ key, name: key, dataType: "string", rename: false });

describe("upsertAttributeKeysInBatches", () => {
  test("binds the keys in code-unit order, whatever order the request named them in", async () => {
    const bound: unknown[][] = [];
    const queryRaw = vi.fn((_strings: TemplateStringsArray, ...values: unknown[]) => {
      bound.push(values);
      return Promise.resolve([]);
    });
    const tx = { $queryRaw: queryRaw } as unknown as Prisma.TransactionClient;
    // "Z" sorts before "a" by code unit, where a locale-aware order would put it last.
    const upserts = new Map(["plan", "Zone", "age", "éclair", "Age"].map((key) => [key, upsert(key)]));

    await upsertAttributeKeysInBatches(tx, upserts, "ws_1", "dir_1", new Map());

    expect(queryRaw).toHaveBeenCalledTimes(1);
    // The bound columns: ids, keys, names, data types, renames.
    const [, keys, names] = bound[0];
    expect(keys).toEqual(["Age", "Zone", "age", "plan", "éclair"]);
    expect(names).toEqual(keys);
  });
});
