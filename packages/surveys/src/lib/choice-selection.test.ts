import { expect, test } from "vitest";
import { choiceIdsForSelection, resolveChoiceSelection } from "./choice-selection";

const options = [
  { id: "blue", label: "Blue" },
  { id: "red", label: "Red" },
  { id: "other", label: "Other" },
];

test("collected Other stays distinct when its text equals a fixed label", () => {
  const selection = resolveChoiceSelection(["Blue", "Blue"], options, "other", ["other", "blue"]);
  expect(selection.selectedIds).toEqual(["other", "blue"]);
  expect(selection.otherValue).toBe("Blue");
  expect(choiceIdsForSelection(selection, ["blue", "other"])).toEqual(["blue", "other"]);
});

test("legacy guesses remain unknown across reordering and only new user actions establish identity", () => {
  const selection = resolveChoiceSelection(["Removed label", "Blue"], options, "other", [null, "blue"]);
  expect(selection.selectedIds).toEqual(["other", "blue"]);
  expect(choiceIdsForSelection(selection, ["blue", "other", "red"])).toEqual(["blue", null, "red"]);
  expect(choiceIdsForSelection(selection, ["other", "blue"], "other")).toEqual(["other", "blue"]);
});

test("unknown selections cannot steal an identity reserved by a later collected slot", () => {
  const selection = resolveChoiceSelection(["Blue", "Blue"], options, "other", [null, "blue"]);
  expect(selection.selectedIds).toEqual(["other", "blue"]);
  expect(choiceIdsForSelection(selection, selection.selectedIds)).toEqual([null, "blue"]);
});
