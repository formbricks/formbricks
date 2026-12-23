import { createMockBlock, createMockElement, createMockSurvey, mockT } from "./__mocks__/blocks-setup";
import { assert, describe, expect, test } from "vitest";
import {
  addBlock,
  deleteBlock,
  duplicateBlock,
  findElementLocation,
  getBlockDisplayName,
  isAutoBlockName,
  isElementIdUnique,
  moveBlock,
  renumberAutoNamedBlocks,
  updateBlock,
} from "./blocks";

describe("isAutoBlockName", () => {
  test("should treat the auto-generated pattern as unset", () => {
    expect(isAutoBlockName("Block 1")).toBe(true);
    expect(isAutoBlockName("Block 42")).toBe(true);
  });

  test("should not treat a blank name as auto-generated", () => {
    // A cleared field is an edit in progress; renumbering must not overwrite it.
    expect(isAutoBlockName("")).toBe(false);
    expect(isAutoBlockName("   ")).toBe(false);
  });

  test("should treat a creator-set name as set", () => {
    expect(isAutoBlockName("Screening")).toBe(false);
    expect(isAutoBlockName("Block A")).toBe(false);
    expect(isAutoBlockName("Block 1 - Screening")).toBe(false);
  });
});

describe("getBlockDisplayName", () => {
  test("should return the creator's name when set", () => {
    const block = createMockBlock("block-1", "Screening");
    expect(getBlockDisplayName(block, 4, mockT)).toBe("Screening");
  });

  test("should trim the creator's name", () => {
    const block = createMockBlock("block-1", "  Screening  ");
    expect(getBlockDisplayName(block, 0, mockT)).toBe("Screening");
  });

  test("should keep an auto-generated name as-is", () => {
    // Resequencing auto names is renumberAutoNamedBlocks's job, not the label helper's.
    const block = createMockBlock("block-1", "Block 3");
    expect(getBlockDisplayName(block, 0, mockT)).toBe("Block 3");
  });

  test("should fall back to the current position for a blank name", () => {
    const block = createMockBlock("block-1", "   ");
    expect(getBlockDisplayName(block, 1, mockT)).toBe("Block 2");
  });
});

describe("renumberAutoNamedBlocks", () => {
  test("should resequence auto-generated names to match position", () => {
    const blocks = [createMockBlock("b1", "Block 4"), createMockBlock("b2", "Block 9")];

    expect(renumberAutoNamedBlocks(blocks).map((block) => block.name)).toEqual(["Block 1", "Block 2"]);
  });

  test("should leave creator-set names untouched", () => {
    const blocks = [
      createMockBlock("b1", "Screening"),
      createMockBlock("b2", "Block 7"),
      createMockBlock("b3", "Feedback"),
    ];

    expect(renumberAutoNamedBlocks(blocks).map((block) => block.name)).toEqual([
      "Screening",
      "Block 2",
      "Feedback",
    ]);
  });

  test("should leave a blank name blank", () => {
    const blocks = [createMockBlock("b1", "Screening"), createMockBlock("b2", "   ")];

    expect(renumberAutoNamedBlocks(blocks)[1].name).toBe("   ");
  });
});

describe("isElementIdUnique", () => {
  test("should return true for a unique element ID", () => {
    const blocks = [
      createMockBlock("block-1", "Block 1", [createMockElement("q1")]),
      createMockBlock("block-2", "Block 2", [createMockElement("q2")]),
    ];

    expect(isElementIdUnique("q3", blocks)).toBe(true);
  });

  test("should return false for a duplicate element ID", () => {
    const blocks = [
      createMockBlock("block-1", "Block 1", [createMockElement("q1")]),
      createMockBlock("block-2", "Block 2", [createMockElement("q2")]),
    ];

    expect(isElementIdUnique("q1", blocks)).toBe(false);
    expect(isElementIdUnique("q2", blocks)).toBe(false);
  });

  test("should return true for empty blocks", () => {
    expect(isElementIdUnique("q1", [])).toBe(true);
  });
});

describe("findElementLocation", () => {
  test("should find element location correctly", () => {
    const element1 = createMockElement("q1");
    const element2 = createMockElement("q2");
    const block1 = createMockBlock("block-1", "Block 1", [element1]);
    const block2 = createMockBlock("block-2", "Block 2", [element2]);
    const survey = createMockSurvey([block1, block2]);

    const result = findElementLocation(survey, "q2");

    expect(result.blockId).toBe("block-2");
    expect(result.blockIndex).toBe(1);
    expect(result.elementIndex).toBe(0);
    expect(result.block).toEqual(block2);
  });

  test("should return null values when element is not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);

    const result = findElementLocation(survey, "nonexistent");

    expect(result.blockId).toBe(null);
    expect(result.blockIndex).toBe(-1);
    expect(result.elementIndex).toBe(-1);
    expect(result.block).toBe(null);
  });

  test("should find element in the middle of multiple elements", () => {
    const elements = [createMockElement("q1"), createMockElement("q2"), createMockElement("q3")];
    const block = createMockBlock("block-1", "Block 1", elements);
    const survey = createMockSurvey([block]);

    const result = findElementLocation(survey, "q2");

    expect(result.blockId).toBe("block-1");
    expect(result.blockIndex).toBe(0);
    expect(result.elementIndex).toBe(1);
  });
});

describe("addBlock", () => {
  test("should add a block to empty survey", () => {
    const survey = createMockSurvey([]);
    const result = addBlock(mockT, survey, { name: "Block 1" });

    assert.isTrue(result.ok);
    expect(result.data.blocks).toHaveLength(1);
    expect(result.data.blocks[0].name).toBe("Block 1");
    expect(result.data.blocks[0].elements).toEqual([]);
  });

  test("should append block to end by default", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = addBlock(mockT, survey, { name: "Block 2" });

    assert.isTrue(result.ok);
    expect(result.data.blocks).toHaveLength(2);
    expect(result.data.blocks[1].name).toBe("Block 2");
  });

  test("should insert block at specific index", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
    ]);
    const result = addBlock(mockT, survey, { name: "Block 1.5" }, 1);

    assert.isTrue(result.ok);
    expect(result.data.blocks).toHaveLength(3);
    // The inserted block keeps the name it was given; the auto-named ones it displaced resequence.
    expect(result.data.blocks.map((block) => block.name)).toEqual(["Block 1", "Block 1.5", "Block 3"]);
  });

  test("should return error for invalid index", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = addBlock(mockT, survey, { name: "Invalid" }, 10);

    assert.isFalse(result.ok);
    expect(result.error.message).toContain("Invalid index");
  });

  test("should return error for negative index", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = addBlock(mockT, survey, { name: "Invalid" }, -1);

    assert.isFalse(result.ok);
    expect(result.error.message).toContain("Invalid index");
  });
});

describe("updateBlock", () => {
  test("should update block name", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Old Name")]);
    const result = updateBlock(survey, "block-1", { name: "New Name" });

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].name).toBe("New Name");
  });

  test("should update multiple block attributes", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = updateBlock(survey, "block-1", {
      name: "Updated",
      buttonLabel: { default: "Next" },
    });

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].name).toBe("Updated");
    expect(result.data.blocks[0].buttonLabel).toEqual({ default: "Next" });
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = updateBlock(survey, "nonexistent", { name: "Updated" });

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should return error when trying to update id", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = updateBlock(survey, "block-1", { id: "new-id" } as Parameters<typeof updateBlock>[2]);

    assert.isFalse(result.ok);
    expect(result.error.message).toBe("Block ID cannot be updated");
  });
});

describe("deleteBlock", () => {
  test("should delete a block", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
    ]);
    const result = deleteBlock(survey, "block-1");

    assert.isTrue(result.ok);
    expect(result.data.blocks).toHaveLength(1);
    expect(result.data.blocks[0].id).toBe("block-2");
  });

  test("should return error when trying to delete the last block", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = deleteBlock(survey, "block-1");

    assert.isFalse(result.ok);
    expect(result.error.message).toBe("Cannot delete the last block in the survey");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
    ]);
    const result = deleteBlock(survey, "nonexistent");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should handle deleting from empty survey", () => {
    const survey = createMockSurvey([]);
    const result = deleteBlock(survey, "block-1");

    expect(result.ok).toBe(false);
  });
});

describe("duplicateBlock", () => {
  test("should duplicate a block with new IDs", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1"), createMockElement("q2")]),
    ]);
    const result = duplicateBlock(survey, "block-1");

    assert.isTrue(result.ok);
    expect(result.data.blocks).toHaveLength(2);
    // The copy carries the source's name, then resequences because that name is auto-generated.
    expect(result.data.blocks[1].name).toBe("Block 2");
    expect(result.data.blocks[1].id).not.toBe("block-1");
    expect(result.data.blocks[1].elements[0].id).not.toBe("q1");
    expect(result.data.blocks[1].elements[1].id).not.toBe("q2");
    expect(result.data.blocks[1].elements[0].isDraft).toBe(true);
    expect(result.data.blocks[1].elements[1].isDraft).toBe(true);
  });

  test("should clear logic when duplicating", () => {
    const blockWithLogic = createMockBlock("block-1", "Block 1", [createMockElement("q1")]);
    blockWithLogic.logic = [
      {
        id: "logic-1",
        conditions: {
          id: "cond-1",
          connector: "and",
          conditions: [],
        },
        actions: [],
      },
    ];
    blockWithLogic.logicFallback = "block-2";

    const survey = createMockSurvey([blockWithLogic]);
    const result = duplicateBlock(survey, "block-1");

    assert.isTrue(result.ok);
    expect(result.data.blocks[1].logic).toBeUndefined();
    expect(result.data.blocks[1].logicFallback).toBeUndefined();
  });

  test("should insert duplicate after original block", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
      createMockBlock("block-3", "Block 3"),
    ]);
    const result = duplicateBlock(survey, "block-2");

    assert.isTrue(result.ok);
    expect(result.data.blocks).toHaveLength(4);
    expect(result.data.blocks[2].name).toBe("Block 3");
    expect(result.data.blocks[1].id).toBe("block-2");
    expect(result.data.blocks[3].id).toBe("block-3");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = duplicateBlock(survey, "nonexistent");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });
});

describe("moveBlock", () => {
  test("should move block up", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
      createMockBlock("block-3", "Block 3"),
    ]);
    const result = moveBlock(survey, "block-2", "up");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].id).toBe("block-2");
    expect(result.data.blocks[1].id).toBe("block-1");
    expect(result.data.blocks[2].id).toBe("block-3");
  });

  test("should move block down", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
      createMockBlock("block-3", "Block 3"),
    ]);
    const result = moveBlock(survey, "block-2", "down");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].id).toBe("block-1");
    expect(result.data.blocks[1].id).toBe("block-3");
    expect(result.data.blocks[2].id).toBe("block-2");
  });

  test("should not move first block up", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
    ]);
    const result = moveBlock(survey, "block-1", "up");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].id).toBe("block-1");
    expect(result.data.blocks[1].id).toBe("block-2");
  });

  test("should not move last block down", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1"),
      createMockBlock("block-2", "Block 2"),
    ]);
    const result = moveBlock(survey, "block-2", "down");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].id).toBe("block-1");
    expect(result.data.blocks[1].id).toBe("block-2");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const result = moveBlock(survey, "nonexistent", "up");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });
});

describe("creator-set block names survive block mutations", () => {
  // Blocks used to be renumbered on every mutation, which silently overwrote any name the
  // creator had typed. These pin that down: a title has to outlive each block operation.
  const surveyWithTitledBlock = () =>
    createMockSurvey([
      createMockBlock("block-1", "Screening", [createMockElement("q1")]),
      createMockBlock("block-2", "Block 2", [createMockElement("q2")]),
      createMockBlock("block-3", "Feedback", [createMockElement("q3")]),
    ]);

  test("should keep names when a block is added before them", () => {
    const result = addBlock(mockT, surveyWithTitledBlock(), { elements: [createMockElement("q0")] }, 0);

    assert.isTrue(result.ok);
    expect(result.data.blocks.map((block) => block.name)).toEqual([
      "Block 1",
      "Screening",
      "Block 3",
      "Feedback",
    ]);
  });

  test("should keep names when a block is deleted", () => {
    const result = deleteBlock(surveyWithTitledBlock(), "block-2");

    assert.isTrue(result.ok);
    expect(result.data.blocks.map((block) => block.name)).toEqual(["Screening", "Feedback"]);
  });

  test("should carry the name onto a duplicated block", () => {
    const result = duplicateBlock(surveyWithTitledBlock(), "block-1");

    assert.isTrue(result.ok);
    expect(result.data.blocks.map((block) => block.name)).toEqual([
      "Screening",
      "Screening",
      "Block 3",
      "Feedback",
    ]);
  });

  test("should keep names when blocks are reordered", () => {
    const result = moveBlock(surveyWithTitledBlock(), "block-3", "up");

    assert.isTrue(result.ok);
    expect(result.data.blocks.map((block) => block.name)).toEqual(["Screening", "Feedback", "Block 3"]);
  });
});
