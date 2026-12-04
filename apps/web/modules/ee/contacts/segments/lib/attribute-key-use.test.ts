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
  $queryRaw: vi.fn(async (_sql: TemplateStringsArray, _directoryId: string, keys: string[]) =>
    keys.filter((key) => present.includes(key)).map((key) => ({ key }))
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
});
