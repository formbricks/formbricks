import { describe, expect, test, vi } from "vitest";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TBaseFilters } from "@formbricks/types/segment";
import { holdSegmentFilterAttributeKeys, lockSegmentFilterAttributeKeys } from "./attribute-key-use";

vi.mock("server-only", () => ({}));

const attribute = (key: string) => ({
  id: `f_${key}`,
  connector: null,
  resource: {
    id: `r_${key}`,
    root: { type: "attribute", contactAttributeKey: key },
    qualifier: { operator: "equals" },
    value: "pro",
  },
});
const userIdFilter = {
  id: "f_user",
  connector: "and",
  resource: {
    id: "r_user",
    root: { type: "person", personIdentifier: "userId" },
    qualifier: { operator: "equals" },
    value: "u1",
  },
};
const tree = (...nodes: unknown[]) => nodes as TBaseFilters;

/** A transaction whose `FOR KEY SHARE` read finds `present` among the keys asked for. */
const txWith = (present: string[]) => ({
  $queryRaw: vi.fn((_sql: TemplateStringsArray, _directoryId: string, keys: string[]) =>
    Promise.resolve(keys.filter((key) => present.includes(key)).map((key) => ({ key })))
  ),
});

describe("lockSegmentFilterAttributeKeys (ENG-7746)", () => {
  test("holds every key the tree names, nested and person userId included, in one locking read", async () => {
    const tx = txWith(["plan", "role", "userId"]);
    const filters = tree(
      attribute("plan"),
      { id: "g", connector: "and", resource: [attribute("role")] },
      userIdFilter
    );

    expect(await lockSegmentFilterAttributeKeys(tx as never, { directoryId: "dir_1", filters })).toEqual([]);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const [sql, directoryId, keys] = tx.$queryRaw.mock.calls[0];
    expect(sql.join("?")).toContain("FOR KEY SHARE");
    expect(directoryId).toBe("dir_1");
    expect(keys).toEqual(["plan", "role", "userId"]);
  });

  test("returns a key the write adds that the directory doesn't have, with its path", async () => {
    const tx = txWith(["plan"]);

    const gone = await lockSegmentFilterAttributeKeys(tx as never, {
      directoryId: "dir_1",
      filters: tree(attribute("plan"), attribute("gone")),
      basePath: "targeting.filters",
    });

    expect(gone).toEqual([
      { kind: "attributeKey", value: "gone", path: "targeting.filters.1.resource.root.contactAttributeKey" },
    ]);
  });

  test("keeps a missing key the stored filters already name, and still holds it", async () => {
    const tx = txWith([]);

    const gone = await lockSegmentFilterAttributeKeys(tx as never, {
      directoryId: "dir_1",
      filters: tree(attribute("legacy")),
      storedFilters: tree(attribute("legacy")),
    });

    expect(gone).toEqual([]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  test("reads nothing for a tree that names no key", async () => {
    const tx = txWith([]);

    expect(await lockSegmentFilterAttributeKeys(tx as never, { directoryId: "dir_1", filters: [] })).toEqual(
      []
    );
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("holdSegmentFilterAttributeKeys (ENG-7746)", () => {
  test("refuses a gone key the write adds with the 422 the internal routes give", async () => {
    await expect(
      holdSegmentFilterAttributeKeys(txWith([]) as never, {
        directoryId: "dir_1",
        filters: tree(attribute("gone")),
      })
    ).rejects.toEqual(
      new InvalidInputError("Contact attribute key 'gone' was not found in this contact directory")
    );
  });

  test("lets the write through when every key it adds is held", async () => {
    await expect(
      holdSegmentFilterAttributeKeys(txWith(["plan"]) as never, {
        directoryId: "dir_1",
        filters: tree(attribute("plan")),
      })
    ).resolves.toBeUndefined();
  });

  /** A transaction whose segment row read returns `stored` (the row's filters) and whose key read finds `present`. */
  const txWithSegment = (stored: TBaseFilters | null, present: string[]) => {
    const keys = txWith(present).$queryRaw;
    return {
      $queryRaw: vi.fn(async (sql: TemplateStringsArray, ...values: unknown[]) =>
        sql.join("?").includes('FROM "Segment"')
          ? stored === null
            ? []
            : [{ filters: stored }]
          : keys(sql, values[0] as string, values[1] as string[])
      ),
    };
  };

  test("takes the stored filters from the segment's row, locked before the keys", async () => {
    const tx = txWithSegment(tree(attribute("legacy")), []);

    await expect(
      holdSegmentFilterAttributeKeys(tx as never, {
        directoryId: "dir_1",
        filters: tree(attribute("legacy")),
        segmentId: "seg_1",
      })
    ).resolves.toBeUndefined();

    const [rowLock, keyLock] = tx.$queryRaw.mock.calls;
    expect(rowLock[0].join("?")).toMatch(/FROM "Segment" WHERE "id" = \? FOR NO KEY UPDATE/);
    expect(rowLock[1]).toBe("seg_1");
    expect(keyLock[0].join("?")).toContain("FOR KEY SHARE");
  });

  test("refuses a gone key a concurrent save dropped from the row, whatever the caller read earlier", async () => {
    // The row no longer names `legacy` (a save dropped it and a delete removed the key since).
    const tx = txWithSegment(tree(attribute("plan")), ["plan"]);

    await expect(
      holdSegmentFilterAttributeKeys(tx as never, {
        directoryId: "dir_1",
        filters: tree(attribute("legacy")),
        segmentId: "seg_1",
      })
    ).rejects.toEqual(
      new InvalidInputError("Contact attribute key 'legacy' was not found in this contact directory")
    );
  });

  test("exempts nothing when the segment's row is gone", async () => {
    await expect(
      holdSegmentFilterAttributeKeys(txWithSegment(null, []) as never, {
        directoryId: "dir_1",
        filters: tree(attribute("legacy")),
        segmentId: "seg_1",
      })
    ).rejects.toBeInstanceOf(InvalidInputError);
  });
});
