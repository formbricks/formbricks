import { describe, expect, test } from "vitest";
import {
  type TV3PublicBlock,
  applySurveyBlockOperations,
  findDuplicateBlockId,
  readPublicBlocks,
  remapBlockInvalidParamPath,
  reorderSurveyBlocks,
} from "./blocks";
import type { TV3SurveyBlockOp } from "./schemas";

const block = (id: string, name = id): TV3PublicBlock => ({
  id,
  name,
  elements: [{ id: `${id}-el`, type: "openText", headline: { "en-US": name }, required: false }],
});

const A = block("blk_a");
const B = block("blk_b");
const C = block("blk_c");
const current = [A, B, C];

const ids = (blocks: readonly TV3PublicBlock[]): string[] => blocks.map((b) => b.id);

const expectOk = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  expect(result.ok).toBe(true);
  return result as Extract<T, { ok: true }>;
};

const expectFail = <T extends { ok: boolean }>(result: T): Extract<T, { ok: false }> => {
  expect(result.ok).toBe(false);
  return result as Extract<T, { ok: false }>;
};

describe("readPublicBlocks", () => {
  test("returns a copy of a well-formed block array", () => {
    const result = readPublicBlocks({ blocks: current });
    expect(result).not.toBeNull();
    expect(result).not.toBe(current);
    expect(ids(result as TV3PublicBlock[])).toEqual(["blk_a", "blk_b", "blk_c"]);
  });

  test("rejects a non-array or an entry without a usable id", () => {
    expect(readPublicBlocks({ blocks: undefined })).toBeNull();
    expect(readPublicBlocks({ blocks: [{ name: "no id" }] })).toBeNull();
    expect(readPublicBlocks({ blocks: [{ id: "" }] })).toBeNull();
  });
});

describe("applySurveyBlockOperations — update", () => {
  test("replaces the whole block and keeps position", () => {
    const replacement = { id: "blk_b", name: "renamed", elements: [] };
    const result = expectOk(
      applySurveyBlockOperations(current, [{ op: "update", id: "blk_b", block: replacement }])
    );

    expect(ids(result.blocks)).toEqual(["blk_a", "blk_b", "blk_c"]);
    expect(result.blocks[1]).toEqual(replacement);
    expect(result.blockPathByIndex.get(1)).toBe("ops.0.block");
    expect(result.blockPathByIndex.get(0)).toBe("blocks.0");
  });

  test("fills in an omitted block.id from the op id", () => {
    const result = expectOk(
      applySurveyBlockOperations(current, [{ op: "update", id: "blk_a", block: { name: "no id here" } }])
    );
    expect(result.blocks[0]).toEqual({ name: "no id here", id: "blk_a" });
  });

  test("rejects a block.id that contradicts the op id", () => {
    const result = expectFail(
      applySurveyBlockOperations(current, [
        { op: "update", id: "blk_a", block: { id: "blk_other", name: "x" } },
      ])
    );
    expect(result.invalidParams).toEqual([
      expect.objectContaining({
        name: "ops.0.block.id",
        code: "immutable_identifier",
        identifier: "blk_other",
      }),
    ]);
  });

  test("rejects an unknown target", () => {
    const result = expectFail(
      applySurveyBlockOperations(current, [{ op: "update", id: "blk_zz", block: { id: "blk_zz" } }])
    );
    expect(result.invalidParams).toEqual([
      expect.objectContaining({ name: "ops.0.id", code: "dangling_reference", missingId: "blk_zz" }),
    ]);
  });
});

describe("applySurveyBlockOperations — insert", () => {
  test.each([
    ["start", { type: "start" as const }, ["blk_new", "blk_a", "blk_b", "blk_c"]],
    ["end", { type: "end" as const }, ["blk_a", "blk_b", "blk_c", "blk_new"]],
    ["after", { type: "after" as const, blockId: "blk_a" }, ["blk_a", "blk_new", "blk_b", "blk_c"]],
  ])("positions a new block at %s", (_label, position, expected) => {
    const result = expectOk(
      applySurveyBlockOperations(current, [{ op: "insert", block: block("blk_new"), position }])
    );
    expect(ids(result.blocks)).toEqual(expected);
  });

  test("can anchor after a block inserted earlier in the same request", () => {
    const result = expectOk(
      applySurveyBlockOperations(current, [
        { op: "insert", block: block("blk_x"), position: { type: "start" } },
        { op: "insert", block: block("blk_y"), position: { type: "after", blockId: "blk_x" } },
      ])
    );
    expect(ids(result.blocks)).toEqual(["blk_x", "blk_y", "blk_a", "blk_b", "blk_c"]);
    expect(result.blockPathByIndex.get(0)).toBe("ops.0.block");
    expect(result.blockPathByIndex.get(1)).toBe("ops.1.block");
    // The stored blocks moved right by two, but the map still names them where GET shows them.
    expect(result.blockPathByIndex.get(2)).toBe("blocks.0");
  });

  test("requires an id on the inserted block", () => {
    const result = expectFail(
      applySurveyBlockOperations(current, [
        { op: "insert", block: { name: "anonymous" }, position: { type: "end" } },
      ])
    );
    expect(result.invalidParams[0]).toMatchObject({
      name: "ops.0.block.id",
      code: "missing_required_field",
    });
  });

  test("rejects an id that already exists, and one inserted twice in the same request", () => {
    const clash = expectFail(
      applySurveyBlockOperations(current, [
        { op: "insert", block: block("blk_b"), position: { type: "end" } },
      ])
    );
    expect(clash.invalidParams[0]).toMatchObject({
      name: "ops.0.block.id",
      code: "duplicate_identifier",
      firstUsedAt: "blocks.1.id",
    });

    const twice = expectFail(
      applySurveyBlockOperations(current, [
        { op: "insert", block: block("blk_new"), position: { type: "end" } },
        { op: "insert", block: block("blk_new"), position: { type: "end" } },
      ])
    );
    expect(twice.failedOpIndex).toBe(1);
    expect(twice.invalidParams[0]).toMatchObject({ code: "duplicate_identifier" });
  });

  test("rejects an unknown anchor", () => {
    const result = expectFail(
      applySurveyBlockOperations(current, [
        { op: "insert", block: block("blk_new"), position: { type: "after", blockId: "blk_zz" } },
      ])
    );
    expect(result.invalidParams[0]).toMatchObject({
      name: "ops.0.position.blockId",
      code: "dangling_reference",
    });
  });
});

describe("applySurveyBlockOperations — remove and sequencing", () => {
  test("removes an existing block", () => {
    const result = expectOk(applySurveyBlockOperations(current, [{ op: "remove", id: "blk_b" }]));
    expect(ids(result.blocks)).toEqual(["blk_a", "blk_c"]);
  });

  test("rejects removing a block that is not there", () => {
    const result = expectFail(applySurveyBlockOperations(current, [{ op: "remove", id: "blk_zz" }]));
    expect(result.invalidParams[0]).toMatchObject({ name: "ops.0.id", code: "dangling_reference" });
  });

  test("a later op sees the effect of an earlier one", () => {
    const result = expectFail(
      applySurveyBlockOperations(current, [
        { op: "remove", id: "blk_b" },
        { op: "update", id: "blk_b", block: { id: "blk_b" } },
      ])
    );
    expect(result.failedOpIndex).toBe(1);
    expect(result.invalidParams[0]).toMatchObject({ name: "ops.1.id", code: "dangling_reference" });
  });

  test("remove-then-insert of the same id is allowed", () => {
    const result = expectOk(
      applySurveyBlockOperations(current, [
        { op: "remove", id: "blk_a" },
        { op: "insert", block: block("blk_a", "reborn"), position: { type: "end" } },
      ])
    );
    expect(ids(result.blocks)).toEqual(["blk_b", "blk_c", "blk_a"]);
  });

  test("emptying the survey is rejected once, at the end, not per-op", () => {
    // remove(only) -> insert(new) must stay legal, so the check cannot fire mid-sequence.
    const rescued = expectOk(
      applySurveyBlockOperations(
        [A],
        [
          { op: "remove", id: "blk_a" },
          { op: "insert", block: block("blk_new"), position: { type: "end" } },
        ]
      )
    );
    expect(ids(rescued.blocks)).toEqual(["blk_new"]);

    const emptied = expectFail(
      applySurveyBlockOperations(current, [
        { op: "remove", id: "blk_a" },
        { op: "remove", id: "blk_b" },
        { op: "remove", id: "blk_c" },
      ])
    );
    expect(emptied.failedOpIndex).toBe(2);
    expect(emptied.invalidParams[0].name).toBe("ops.2.id");
    expect(emptied.invalidParams[0].reason).toMatch(/no blocks/);
  });

  test("reports only the first failing op", () => {
    const result = expectFail(
      applySurveyBlockOperations(current, [
        { op: "remove", id: "nope_1" },
        { op: "remove", id: "nope_2" },
      ])
    );
    expect(result.failedOpIndex).toBe(0);
    expect(result.invalidParams).toHaveLength(1);
  });

  test("reports a summary and never mutates its inputs", () => {
    const ops: TV3SurveyBlockOp[] = [
      { op: "update", id: "blk_a", block: { id: "blk_a" } },
      { op: "insert", block: block("blk_new"), position: { type: "end" } },
      { op: "remove", id: "blk_c" },
    ];
    const snapshot = JSON.stringify(current);

    const result = expectOk(applySurveyBlockOperations(current, ops));

    expect(result.summary).toEqual({ opCount: 3, updateCount: 1, insertCount: 1, removeCount: 1 });
    expect(JSON.stringify(current)).toBe(snapshot);
  });
});

describe("reorderSurveyBlocks", () => {
  test("applies a permutation", () => {
    const result = expectOk(reorderSurveyBlocks(current, ["blk_c", "blk_a", "blk_b"]));
    expect(ids(result.blocks)).toEqual(["blk_c", "blk_a", "blk_b"]);
    expect(result.unchanged).toBe(false);
  });

  test("flags an order identical to the current one, so the caller can skip the write", () => {
    const result = expectOk(reorderSurveyBlocks(current, ["blk_a", "blk_b", "blk_c"]));
    expect(result.unchanged).toBe(true);
  });

  test("reports unknown, duplicate and missing ids together", () => {
    const result = expectFail(reorderSurveyBlocks(current, ["blk_a", "blk_a", "blk_zz"]));

    expect(result.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "order.1", code: "duplicate_identifier", firstUsedAt: "order.0" }),
        expect.objectContaining({ name: "order.2", code: "dangling_reference", missingId: "blk_zz" }),
        expect.objectContaining({ name: "order", code: "missing_required_field", missingId: "blk_b" }),
        expect.objectContaining({ name: "order", code: "missing_required_field", missingId: "blk_c" }),
      ])
    );
  });

  test("a dropped block is caught — the failure whole-array replacement misses", () => {
    const result = expectFail(reorderSurveyBlocks(current, ["blk_a", "blk_b"]));
    expect(result.invalidParams).toEqual([
      expect.objectContaining({ code: "missing_required_field", missingId: "blk_c" }),
    ]);
  });
});

describe("applySurveyBlockOperations — path map for untouched blocks", () => {
  test("an untouched block keeps its stored index after an earlier remove", () => {
    // Validation runs on the post-op array, where C now sits at index 1. The caller's GET shows it at
    // blocks.2, and that is the coordinate any problem in it has to be reported at.
    const result = expectOk(applySurveyBlockOperations(current, [{ op: "remove", id: "blk_a" }]));

    expect(ids(result.blocks)).toEqual(["blk_b", "blk_c"]);
    expect(result.blockPathByIndex.get(0)).toBe("blocks.1");
    expect(result.blockPathByIndex.get(1)).toBe("blocks.2");
  });
});

describe("reorderSurveyBlocks — path map", () => {
  test("maps every new slot back to the block's stored index", () => {
    const result = expectOk(reorderSurveyBlocks(current, ["blk_c", "blk_a", "blk_b"]));

    expect([...result.blockPathByIndex.entries()]).toEqual([
      [0, "blocks.2"],
      [1, "blocks.0"],
      [2, "blocks.1"],
    ]);
  });
});

describe("remapBlockInvalidParamPath", () => {
  // Post-op index → caller-visible prefix: block 1 came from op 3, block 0 is stored block 0, and block 2
  // is stored block 3 (an earlier entry was removed).
  const origins = new Map([
    [0, "blocks.0"],
    [1, "ops.3.block"],
    [2, "blocks.3"],
  ]);

  test("rewrites a path into a block the request touched", () => {
    expect(
      remapBlockInvalidParamPath({ name: "blocks.1.elements.0.headline", reason: "r" }, origins)
    ).toMatchObject({ name: "ops.3.block.elements.0.headline" });
  });

  test("rewrites a bare block path", () => {
    expect(remapBlockInvalidParamPath({ name: "blocks.1", reason: "r" }, origins)).toMatchObject({
      name: "ops.3.block",
    });
  });

  test("rewrites an element buttonUrl issue into the op that produced the block", () => {
    expect(
      remapBlockInvalidParamPath(
        {
          name: "blocks.1.elements.0.buttonUrl",
          reason: "tel: link must include a valid phone number",
        },
        origins
      )
    ).toEqual({
      name: "ops.3.block.elements.0.buttonUrl",
      reason: "tel: link must include a valid phone number",
    });
  });

  test("leaves untouched blocks and non-block paths alone", () => {
    expect(remapBlockInvalidParamPath({ name: "blocks.0.logic.0", reason: "r" }, origins).name).toBe(
      "blocks.0.logic.0"
    );
    expect(remapBlockInvalidParamPath({ name: "endings.0.headline", reason: "r" }, origins).name).toBe(
      "endings.0.headline"
    );
  });

  test("reports an untouched block at its stored index, not its post-op slot", () => {
    expect(remapBlockInvalidParamPath({ name: "blocks.2.logic.0", reason: "r" }, origins).name).toBe(
      "blocks.3.logic.0"
    );
  });

  test("remaps firstUsedAt and conflictsWith too, since they are paths into the same array", () => {
    // A duplicate-id report names both copies. Translating only `name` hands the caller
    // `ops.3.block.elements.0.id` beside `blocks.1.elements.0.id` — half in coordinates it sent, half
    // in coordinates it never did.
    expect(
      remapBlockInvalidParamPath(
        {
          name: "blocks.1.elements.0.id",
          reason: "r",
          code: "duplicate_identifier",
          firstUsedAt: "blocks.1.elements.1.id",
          conflictsWith: "blocks.0.elements.0.id",
        },
        origins
      )
    ).toMatchObject({
      name: "ops.3.block.elements.0.id",
      firstUsedAt: "ops.3.block.elements.1.id",
      // Block 0 was not touched by the request, so its path stays where the problem is.
      conflictsWith: "blocks.0.elements.0.id",
    });
  });

  test("preserves every other field on the param", () => {
    const param = {
      name: "blocks.1.id",
      reason: "r",
      code: "duplicate_identifier" as const,
      identifier: "x",
    };
    expect(remapBlockInvalidParamPath(param, origins)).toEqual({ ...param, name: "ops.3.block.id" });
  });
});

describe("reorderSurveyBlocks diagnostics bound", () => {
  // The 2 MB request bound does not bound the response: one diagnostic per bad id turns a body of
  // junk ids into a reply several times its size. Report a usable prefix, then a count.
  test("caps the reported problems and says how many were left out", () => {
    const current = [{ id: "blk_a" }, { id: "blk_b" }] as never;
    const order = Array.from({ length: 200 }, (_, index) => `missing_${index}`);

    const result = reorderSurveyBlocks(current, order);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // 50 entries in total, the summary included (ENG-3384's documented `invalid_params` limit).
    expect(result.invalidParams).toHaveLength(50);
    expect(result.invalidParams.at(-1)).toEqual({
      name: "order",
      reason: expect.stringContaining("further problems with this order were not reported"),
    });
  });

  // Capping the *reply* is not the same as capping the *work*. Before this, one six-field object with
  // three template strings was built per entry and then discarded: a 2 MB body of repeated ids is
  // ~419k entries, measured at ~500 MB of transient heap for an 8 KB 422. The ids are only
  // stringified when a diagnostic is actually built, so counting `toString` calls detects the
  // difference deterministically — revert the thunks and this goes from 50 to 200000.
  test("stops building diagnostics at the cap instead of building one per entry", () => {
    const current = [{ id: "blk_a" }, { id: "blk_b" }] as never;
    let stringified = 0;
    const counting = (value: string): string =>
      ({
        toString: () => {
          stringified += 1;
          return value;
        },
      }) as unknown as string;
    const order = Array.from({ length: 200_000 }, (_unused, index) => counting(`missing_${index}`));

    const result = reorderSurveyBlocks(current, order);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.invalidParams).toHaveLength(50);
    // The collector builds at most 50 before it only counts; the reply then keeps 49 plus the summary.
    expect(stringified).toBeLessThanOrEqual(50);
  });

  test("counts every omitted problem, not just the ones it built", () => {
    const current = [{ id: "blk_a" }] as never;
    const order = Array.from({ length: 500 }, (_unused, index) => `missing_${index}`);

    const result = reorderSurveyBlocks(current, order);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // 500 unknown ids + blk_a missing = 501 problems; 49 reported, 452 counted.
    expect(result.invalidParams.at(-1)?.reason).toContain("452 further problems");
  });

  test("reports every problem when they fit under the cap", () => {
    const current = [{ id: "blk_a" }, { id: "blk_b" }] as never;

    const result = reorderSurveyBlocks(current, ["blk_a", "nope"]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // blk_b missing + `nope` unknown, and nothing about a cap.
    expect(result.invalidParams).toHaveLength(2);
  });
});

describe("insert collisions name the other copy where the caller can find it", () => {
  test("a collision with a block an earlier op inserted points at that op, not at blocks.<i>", () => {
    const current = [block("blk_a")];
    const result = applySurveyBlockOperations(current, [
      { op: "insert", block: { id: "blk_new", name: "first copy" }, position: { type: "end" } },
      { op: "insert", block: { id: "blk_new", name: "second copy" }, position: { type: "end" } },
    ] as TV3SurveyBlockOp[]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.invalidParams[0]).toMatchObject({
      name: "ops.1.block.id",
      code: "duplicate_identifier",
      firstUsedAt: "ops.0.block.id",
    });
  });

  test("a collision with a stored block names the stored path, even after an earlier op shifted it", () => {
    const result = applySurveyBlockOperations([block("blk_a"), block("blk_b")], [
      { op: "remove", id: "blk_a" },
      { op: "insert", block: { id: "blk_b", name: "dup" }, position: { type: "start" } },
    ] as TV3SurveyBlockOp[]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // blk_b sits at index 0 of the working list by now; GET shows it at blocks.1.
    expect(result.invalidParams[0]).toMatchObject({ name: "ops.1.block.id", firstUsedAt: "blocks.1.id" });
  });
});

describe("findDuplicateBlockId", () => {
  test("returns null for unique ids", () => {
    expect(findDuplicateBlockId([block("a"), block("b")])).toBeNull();
  });

  test("names the first repeated id with both positions", () => {
    expect(findDuplicateBlockId([block("a"), block("b"), block("a")])).toEqual({
      id: "a",
      firstIndex: 0,
      index: 2,
    });
  });

  test("a survey with a repeated block id would otherwise lose a block on reorder", () => {
    // The reason the guard exists: `reorderSurveyBlocks` keys by id, so the duplicate collapses and a
    // perfectly-formed permutation of the *unique* ids passes — one block shorter.
    const stored = [block("a", "first a"), block("a", "second a"), block("b")];
    const result = reorderSurveyBlocks(stored, ["b", "a"]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.blocks).toHaveLength(2);
    expect(findDuplicateBlockId(stored)).not.toBeNull();
  });
});

/**
 * Several reasons quote the other end of a problem in prose — "first used at blocks.3.elements.1"
 * (reference-validation.ts), "conflicts with … identifier at …", and the recall reasons naming the
 * element they point at. Those sentences are paths too, and remapping only the structured fields left
 * one param disagreeing with itself: `firstUsedAt` in `ops.<n>` coordinates beside a `reason` still
 * naming `blocks.<i>`, an array the caller never sent.
 */
describe("remapBlockInvalidParamPath rewrites paths quoted inside the reason", () => {
  const origins = new Map([[3, "ops.0.block"]]);

  test("translates a quoted path into a block the request touched", () => {
    const param = {
      name: "ops.0.block.elements.1.id",
      reason: "Element id 'q1' is duplicated; first used at blocks.3.elements.1",
      firstUsedAt: "blocks.3.elements.1",
    };

    const remapped = remapBlockInvalidParamPath(param, origins);

    expect(remapped.firstUsedAt).toBe("ops.0.block.elements.1");
    expect(remapped.reason).toBe("Element id 'q1' is duplicated; first used at ops.0.block.elements.1");
  });

  test("leaves a quoted path into an untouched block alone", () => {
    const remapped = remapBlockInvalidParamPath(
      { name: "blocks.9.name", reason: "Recall points at blocks.9.elements.0, which appears later" },
      origins
    );

    expect(remapped.reason).toBe("Recall points at blocks.9.elements.0, which appears later");
  });

  test("does not disturb a reason carrying no path", () => {
    expect(
      remapBlockInvalidParamPath({ name: "blocks.3.id", reason: "Block 'b1' does not exist" }, origins).reason
    ).toBe("Block 'b1' does not exist");
  });
});

/**
 * ENG-7013: a loop is reported as `name: blocks.<i>.logic` plus "Cyclic logic detected in block <n> (…)",
 * both numbered against the post-op array. The path was remapped to the stored position and the
 * sentence was not, so one param named two different blocks.
 */
describe("remapBlockInvalidParamPath numbers a block named in the reason like its path", () => {
  // Reorder [C, A, B] of stored A, B, C: post-op index 0 is stored block 2, 1 is 0, 2 is 1.
  const reordered = new Map([
    [0, "blocks.2"],
    [1, "blocks.0"],
    [2, "blocks.1"],
  ]);

  test("moves the block number to the stored position, the way the path moves", () => {
    const remapped = remapBlockInvalidParamPath(
      {
        name: "blocks.0.logic",
        reason: "Conditional Logic: Cyclic logic detected in block 1 (C).",
      },
      reordered
    );

    expect(remapped).toEqual({
      name: "blocks.2.logic",
      reason: "Conditional Logic: Cyclic logic detected in block 3 (C).",
    });
  });

  test("names a block the request inserted by its ops path, which has no stored number", () => {
    const remapped = remapBlockInvalidParamPath(
      {
        name: "blocks.1.logic",
        reason: "Conditional Logic: Cyclic logic detected in block 2 (New).",
      },
      new Map([[1, "ops.0.block"]])
    );

    expect(remapped).toEqual({
      name: "ops.0.block.logic",
      reason: "Conditional Logic: Cyclic logic detected in the block at ops.0.block (New).",
    });
  });

  test("leaves a block name that quotes the message alone", () => {
    const remapped = remapBlockInvalidParamPath(
      {
        name: "blocks.0.logic",
        reason: "Conditional Logic: Cyclic logic detected in block 1 (Cyclic logic detected in block 2 (x)).",
      },
      reordered
    );

    expect(remapped.reason).toBe(
      "Conditional Logic: Cyclic logic detected in block 3 (Cyclic logic detected in block 2 (x))."
    );
  });

  test("leaves the number alone when the block has no remapped position", () => {
    const param = {
      name: "blocks.9.logic",
      reason: "Conditional Logic: Cyclic logic detected in block 10 (Z).",
    };

    expect(remapBlockInvalidParamPath(param, reordered)).toEqual(param);
  });
});
