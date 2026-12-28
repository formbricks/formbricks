import { createMockBlock, createMockElement, createMockSurvey, mockT } from "./__mocks__/blocks-setup";
import { assert, describe, expect, test } from "vitest";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import {
  addBlock,
  addElementToBlock,
  deleteElementFromBlock,
  duplicateBlock,
  duplicateElementInBlock,
  fillEmptyBlockButtonLabels,
  moveElementInBlock,
  updateElementInBlock,
} from "./blocks";

describe("addElementToBlock", () => {
  test("should add element to block", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const element = createMockElement("q1");
    const result = addElementToBlock(survey, "block-1", element);

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements).toHaveLength(1);
    expect(result.data.blocks[0].elements[0].id).toBe("q1");
    expect(result.data.blocks[0].elements[0].isDraft).toBe(true);
  });

  test("should append element to end by default", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1"), createMockElement("q2")]),
    ]);
    const element = createMockElement("q3");
    const result = addElementToBlock(survey, "block-1", element);

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements).toHaveLength(3);
    expect(result.data.blocks[0].elements[2].id).toBe("q3");
  });

  test("should insert element at specific index", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1"), createMockElement("q2")]),
    ]);
    const element = createMockElement("q1.5");
    const result = addElementToBlock(survey, "block-1", element, 1);

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements).toHaveLength(3);
    expect(result.data.blocks[0].elements[1].id).toBe("q1.5");
    expect(result.data.blocks[0].elements[0].id).toBe("q1");
    expect(result.data.blocks[0].elements[2].id).toBe("q2");
  });

  test("should return error for duplicate element ID", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1")]),
      createMockBlock("block-2", "Block 2", [createMockElement("q2")]),
    ]);
    const element = createMockElement("q1");
    const result = addElementToBlock(survey, "block-2", element);

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Element ID "q1" already exists');
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1")]);
    const element = createMockElement("q1");
    const result = addElementToBlock(survey, "nonexistent", element);

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should return error for invalid index", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const element = createMockElement("q2");
    const result = addElementToBlock(survey, "block-1", element, 10);

    assert.isFalse(result.ok);
    expect(result.error.message).toContain("Invalid index");
  });
});

describe("updateElementInBlock", () => {
  test("should update element headline", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = updateElementInBlock(survey, "block-1", "q1", {
      headline: { default: "Updated Question" },
    });

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements[0].headline).toEqual({ default: "Updated Question" });
  });

  test("should refuse to change the element ID", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = updateElementInBlock(survey, "block-1", "q1", { id: "q2" });

    assert.isFalse(result.ok);
    expect(result.error.message).toBe("Element ID cannot be updated");
  });

  test("should accept an update that repeats the element's own ID", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = updateElementInBlock(survey, "block-1", "q1", {
      id: "q1",
      headline: { default: "Same ID" },
    });

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements[0].id).toBe("q1");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = updateElementInBlock(survey, "nonexistent", "q1", {
      headline: { default: "Updated" },
    });

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should return error when element not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = updateElementInBlock(survey, "block-1", "nonexistent", {
      headline: { default: "Updated" },
    });

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Element with ID "nonexistent" not found');
  });
});

describe("deleteElementFromBlock", () => {
  test("should delete element from block", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1"), createMockElement("q2")]),
    ]);
    const result = deleteElementFromBlock(survey, "block-1", "q1");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements).toHaveLength(1);
    expect(result.data.blocks[0].elements[0].id).toBe("q2");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = deleteElementFromBlock(survey, "nonexistent", "q1");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should return error when element not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = deleteElementFromBlock(survey, "block-1", "nonexistent");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Element with ID "nonexistent" not found');
  });
});

describe("duplicateElementInBlock", () => {
  test("should duplicate element with new ID", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = duplicateElementInBlock(survey, "block-1", "q1");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements).toHaveLength(2);
    expect(result.data.blocks[0].elements[1].id).not.toBe("q1");
    expect(result.data.blocks[0].elements[1].isDraft).toBe(true);
    expect(result.data.blocks[0].elements[1].headline).toEqual({ default: "Test Question" });
  });

  test("should insert duplicate after original element", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [
        createMockElement("q1"),
        createMockElement("q2"),
        createMockElement("q3"),
      ]),
    ]);
    const result = duplicateElementInBlock(survey, "block-1", "q2");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements).toHaveLength(4);
    expect(result.data.blocks[0].elements[1].id).toBe("q2");
    expect(result.data.blocks[0].elements[2].id).not.toBe("q2");
    expect(result.data.blocks[0].elements[3].id).toBe("q3");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = duplicateElementInBlock(survey, "nonexistent", "q1");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should return error when element not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = duplicateElementInBlock(survey, "block-1", "nonexistent");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Element with ID "nonexistent" not found');
  });
});

describe("moveElementInBlock", () => {
  test("should move element up", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [
        createMockElement("q1"),
        createMockElement("q2"),
        createMockElement("q3"),
      ]),
    ]);
    const result = moveElementInBlock(survey, "block-1", "q2", "up");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements[0].id).toBe("q2");
    expect(result.data.blocks[0].elements[1].id).toBe("q1");
    expect(result.data.blocks[0].elements[2].id).toBe("q3");
  });

  test("should move element down", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [
        createMockElement("q1"),
        createMockElement("q2"),
        createMockElement("q3"),
      ]),
    ]);
    const result = moveElementInBlock(survey, "block-1", "q2", "down");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements[0].id).toBe("q1");
    expect(result.data.blocks[0].elements[1].id).toBe("q3");
    expect(result.data.blocks[0].elements[2].id).toBe("q2");
  });

  test("should not move first element up", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1"), createMockElement("q2")]),
    ]);
    const result = moveElementInBlock(survey, "block-1", "q1", "up");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements[0].id).toBe("q1");
    expect(result.data.blocks[0].elements[1].id).toBe("q2");
  });

  test("should not move last element down", () => {
    const survey = createMockSurvey([
      createMockBlock("block-1", "Block 1", [createMockElement("q1"), createMockElement("q2")]),
    ]);
    const result = moveElementInBlock(survey, "block-1", "q2", "down");

    assert.isTrue(result.ok);
    expect(result.data.blocks[0].elements[0].id).toBe("q1");
    expect(result.data.blocks[0].elements[1].id).toBe("q2");
  });

  test("should return error when block not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = moveElementInBlock(survey, "nonexistent", "q1", "up");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Block with ID "nonexistent" not found');
  });

  test("should return error when element not found", () => {
    const survey = createMockSurvey([createMockBlock("block-1", "Block 1", [createMockElement("q1")])]);
    const result = moveElementInBlock(survey, "block-1", "nonexistent", "up");

    assert.isFalse(result.ok);
    expect(result.error.message).toContain('Element with ID "nonexistent" not found');
  });
});

describe("fillEmptyBlockButtonLabels", () => {
  const label = { default: "Continue" };

  test("fills missing and blank labels but keeps filled ones and the skipped block", () => {
    const survey = createMockSurvey([
      { ...createMockBlock("b0", "Block 1"), buttonLabel: { default: "" } },
      createMockBlock("b1", "Block 2"),
      { ...createMockBlock("b2", "Block 3"), buttonLabel: { default: "Go" } },
      createMockBlock("b3", "Block 4"),
    ]);

    const result = fillEmptyBlockButtonLabels(survey, "buttonLabel", label, 3, "default");

    expect(result.blocks.map((block) => block.buttonLabel)).toEqual([
      label,
      label,
      { default: "Go" },
      undefined,
    ]);
  });

  test("leaves a label without the language untouched and returns the same survey when nothing changes", () => {
    const survey = createMockSurvey([
      { ...createMockBlock("b0", "Block 1"), backButtonLabel: { de: "Zurück" } },
    ]);

    expect(fillEmptyBlockButtonLabels(survey, "backButtonLabel", label, -1, "default")).toBe(survey);
  });
});

describe("default codes (ENG-6782)", () => {
  const coded = (id: string, code: string) => ({ ...createMockElement(id), code }) as TSurveyElement;
  const codesIn = (survey: TSurvey) =>
    survey.blocks.flatMap((block) => block.elements.map((e) => (e as { code?: string }).code));
  const choice = (id: string, code?: string) => ({ id, label: { default: id }, ...(code ? { code } : {}) });
  const single = (id: string, code: string, choices: ReturnType<typeof choice>[]) =>
    ({
      id,
      code,
      type: TSurveyElementTypeEnum.MultipleChoiceSingle,
      headline: { default: id },
      required: false,
      shuffleOption: "none",
      choices,
    }) as unknown as TSurveyElement;

  test("a question added to a block takes the next q<n>, never renumbering the rest", () => {
    const survey = createMockSurvey([createMockBlock("b1", "Block 1", [coded("a", "q1"), coded("b", "q4")])]);
    const result = addElementToBlock(survey, "b1", createMockElement("c"), 0);
    expect(result.ok && codesIn(result.data)).toEqual(["q5", "q1", "q4"]);
  });

  test("a new block's questions are coded", () => {
    const survey = createMockSurvey([createMockBlock("b1", "Block 1", [coded("a", "q1")])]);
    const result = addBlock(mockT, survey, { elements: [createMockElement("b")] });
    expect(result.ok && codesIn(result.data)).toEqual(["q1", "q2"]);
  });

  test("a duplicated question gets the next q<n> and keeps its answer codes", () => {
    const survey = createMockSurvey([
      createMockBlock("b1", "Block 1", [single("a", "q1", [choice("x", "1"), choice("y", "2")])]),
    ]);
    const result = duplicateElementInBlock(survey, "b1", "a");
    if (!result.ok) throw result.error;
    const [original, copy] = result.data.blocks[0].elements as unknown as {
      code: string;
      choices: { code: string }[];
    }[];
    expect(original.code).toBe("q1");
    expect(copy.code).toBe("q2");
    expect(copy.choices.map((c) => c.code)).toEqual(["1", "2"]);
  });

  test("a duplicated block's questions get fresh codes after the survey's highest", () => {
    const survey = createMockSurvey([
      createMockBlock("b1", "Block 1", [coded("a", "q1"), coded("b", "q2")]),
      createMockBlock("b2", "Block 2", [coded("c", "q3")]),
    ]);
    const result = duplicateBlock(survey, "b1");
    expect(result.ok && codesIn(result.data)).toEqual(["q1", "q2", "q4", "q5", "q3"]);
  });

  test("an option added to a question is coded, and the existing codes stay", () => {
    const survey = createMockSurvey([
      createMockBlock("b1", "Block 1", [single("a", "q1", [choice("x", "1"), choice("y", "2")])]),
    ]);
    const result = updateElementInBlock(survey, "b1", "a", {
      choices: [choice("x", "1"), choice("y", "2"), choice("z")],
    });
    if (!result.ok) throw result.error;
    const element = result.data.blocks[0].elements[0] as unknown as { choices: { code: string }[] };
    expect(element.choices.map((c) => c.code)).toEqual(["1", "2", "3"]);
  });

  test("deleting a question does not renumber the others", () => {
    const survey = createMockSurvey([
      createMockBlock("b1", "Block 1", [coded("a", "q1"), coded("b", "q2"), coded("c", "q3")]),
    ]);
    const result = deleteElementFromBlock(survey, "b1", "b");
    expect(result.ok && codesIn(result.data)).toEqual(["q1", "q3"]);
  });

  test("an Embedded Data name is skipped", () => {
    const survey = {
      ...createMockSurvey([createMockBlock("b1", "Block 1", [])]),
      hiddenFields: { enabled: true, fieldIds: ["q1"] },
    } as TSurvey;
    const result = addElementToBlock(survey, "b1", createMockElement("a"));
    expect(result.ok && codesIn(result.data)).toEqual(["q2"]);
  });
});
