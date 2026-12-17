import { describe, expect, test } from "vitest";
import type { TContentListSection } from "../types";
import {
  addItem,
  addSection,
  canDeleteSection,
  canMoveItemByStep,
  deleteItem,
  deleteSection,
  duplicateItem,
  duplicateSection,
  getItemDropTarget,
  getPresentOnceTypes,
  moveItem,
  moveItemByStep,
  moveSection,
  moveSectionByStep,
} from "./moves";

type TItem = { id: string; type: string; text?: { value: string } };
type TSection = TContentListSection<TItem> & { background: string };

const item = (id: string, type = "text"): TItem => ({ id, type, text: { value: id } });

const makeSections = (): TSection[] => [
  { id: "s1", background: "photo", items: [item("a", "image"), item("b"), item("c")] },
  { id: "s2", background: "white", items: [item("d", "survey")] },
  { id: "s3", background: "none", items: [] },
];

const ids = (sections: readonly TSection[]) =>
  sections.map((s) => `${s.id}:${s.items.map((i) => i.id).join("")}`);

const counter = () => {
  let n = 0;
  return () => `new${++n}`;
};

const ONCE = new Set(["survey"]);

describe("moveItem", () => {
  test("reorders within a Section", () => {
    expect(ids(moveItem(makeSections(), "a", "s1", 2))).toEqual(["s1:bca", "s2:d", "s3:"]);
    expect(ids(moveItem(makeSections(), "c", "s1", 0))).toEqual(["s1:cab", "s2:d", "s3:"]);
  });

  test("moves down into another Section", () => {
    expect(ids(moveItem(makeSections(), "b", "s2", 1))).toEqual(["s1:ac", "s2:db", "s3:"]);
  });

  test("moves up into another Section", () => {
    expect(ids(moveItem(makeSections(), "d", "s1", 1))).toEqual(["s1:adbc", "s2:", "s3:"]);
  });

  test("moves into an empty Section", () => {
    expect(ids(moveItem(makeSections(), "a", "s3", 0))).toEqual(["s1:bc", "s2:d", "s3:a"]);
  });

  test("keeps the other Sections' fields and does not change the input", () => {
    const sections = makeSections();
    const next = moveItem(sections, "a", "s3", 0);
    expect(next[0].background).toBe("photo");
    expect(ids(sections)).toEqual(["s1:abc", "s2:d", "s3:"]);
  });

  test("returns the same list when nothing moves or the target is full", () => {
    const sections = makeSections();
    expect(moveItem(sections, "a", "s1", 0)).toBe(sections);
    expect(moveItem(sections, "x", "s1", 0)).toBe(sections);
    expect(moveItem(sections, "a", "s2", 0, { maxItemsPerSection: 1 })).toBe(sections);
  });
});

describe("moveItemByStep", () => {
  test("moves one place within a Section", () => {
    expect(ids(moveItemByStep(makeSections(), "b", "up"))).toEqual(["s1:bac", "s2:d", "s3:"]);
    expect(ids(moveItemByStep(makeSections(), "b", "down"))).toEqual(["s1:acb", "s2:d", "s3:"]);
  });

  test("Move up on a Section's first item goes to the end of the Section above", () => {
    expect(ids(moveItemByStep(makeSections(), "d", "up"))).toEqual(["s1:abcd", "s2:", "s3:"]);
  });

  test("Move down on a Section's last item goes to the start of the Section below", () => {
    expect(ids(moveItemByStep(makeSections(), "c", "down"))).toEqual(["s1:ab", "s2:cd", "s3:"]);
    expect(ids(moveItemByStep(makeSections(), "d", "down"))).toEqual(["s1:abc", "s2:", "s3:d"]);
  });

  test("the list's first and last item cannot move further", () => {
    const sections = makeSections();
    expect(canMoveItemByStep(sections, "a", "up")).toBe(false);
    expect(moveItemByStep(sections, "a", "up")).toBe(sections);
    const last: TSection[] = [sections[0], sections[1]];
    expect(canMoveItemByStep(last, "d", "down")).toBe(false);
    expect(moveItemByStep(last, "d", "down")).toBe(last);
  });

  test("does not cross into a full Section", () => {
    expect(canMoveItemByStep(makeSections(), "c", "down", { maxItemsPerSection: 1 })).toBe(false);
  });
});

describe("Sections", () => {
  test("a Section moves with its items", () => {
    expect(ids(moveSection(makeSections(), "s1", 2))).toEqual(["s2:d", "s3:", "s1:abc"]);
    expect(ids(moveSectionByStep(makeSections(), "s2", "up"))).toEqual(["s2:d", "s1:abc", "s3:"]);
    const sections = makeSections();
    expect(moveSectionByStep(sections, "s3", "down")).toBe(sections);
  });

  test("adds a Section up to the limit", () => {
    const sections = makeSections();
    const added = { id: "s4", background: "none", items: [] };
    expect(ids(addSection(sections, added))).toEqual(["s1:abc", "s2:d", "s3:", "s4:"]);
    expect(addSection(sections, added, { maxSections: 3 })).toBe(sections);
  });
});

describe("addItem", () => {
  test("adds at the end of the Section, unless it is full", () => {
    const sections = makeSections();
    expect(ids(addItem(sections, "s1", item("e")))).toEqual(["s1:abce", "s2:d", "s3:"]);
    expect(addItem(sections, "s1", item("e"), { maxItemsPerSection: 3 })).toBe(sections);
  });
});

describe("duplicate", () => {
  test("an item's copy follows it with a new id and the same content", () => {
    const next = duplicateItem(makeSections(), "b", counter(), ONCE);
    expect(ids(next)).toEqual(["s1:abnew1c", "s2:d", "s3:"]);
    expect(next[0].items[2]).toEqual({ id: "new1", type: "text", text: { value: "b" } });
    // A deep copy: editing the copy leaves the original alone.
    expect(next[0].items[2].text).not.toBe(next[0].items[1].text);
  });

  test("an item that exists only once is not copied", () => {
    const sections = makeSections();
    expect(duplicateItem(sections, "d", counter(), ONCE)).toBe(sections);
  });

  test("a Section's copy follows it with new ids, leaving out once-only items", () => {
    const next = duplicateSection(makeSections(), "s1", counter(), ONCE);
    expect(ids(next)).toEqual(["s1:abc", "new1:new2new3new4", "s2:d", "s3:"]);
    expect(next[1].background).toBe("photo");
    expect(ids(duplicateSection(makeSections(), "s2", counter(), ONCE))).toEqual([
      "s1:abc",
      "s2:d",
      "new1:",
      "s3:",
    ]);
  });
});

describe("delete", () => {
  test("deletes an item", () => {
    expect(ids(deleteItem(makeSections(), "b"))).toEqual(["s1:ac", "s2:d", "s3:"]);
  });

  test("deletes a Section with its items", () => {
    expect(ids(deleteSection(makeSections(), "s1"))).toEqual(["s2:d", "s3:"]);
  });

  test("the last Section cannot be deleted", () => {
    const one: TSection[] = [makeSections()[0]];
    expect(canDeleteSection(one)).toBe(false);
    expect(deleteSection(one, "s1")).toBe(one);
  });
});

describe("getItemDropTarget", () => {
  test("over another Section's item: before it, or after it past its middle", () => {
    expect(getItemDropTarget(makeSections(), "a", { id: "d", kind: "item" }, false)).toEqual({
      sectionId: "s2",
      index: 0,
    });
    expect(getItemDropTarget(makeSections(), "a", { id: "d", kind: "item" }, true)).toEqual({
      sectionId: "s2",
      index: 1,
    });
  });

  test("over an item of its own Section: takes its place", () => {
    expect(getItemDropTarget(makeSections(), "a", { id: "c", kind: "item" }, false)).toEqual({
      sectionId: "s1",
      index: 2,
    });
  });

  test("over a Section: the end of it, also when empty; its own Section leaves it where it is", () => {
    expect(getItemDropTarget(makeSections(), "a", { id: "s3", kind: "section" }, false)).toEqual({
      sectionId: "s3",
      index: 0,
    });
    expect(getItemDropTarget(makeSections(), "b", { id: "s1", kind: "section" }, false)).toEqual({
      sectionId: "s1",
      index: 1,
    });
  });
});

test("getPresentOnceTypes lists once-only types already in the list", () => {
  expect([...getPresentOnceTypes(makeSections(), new Set(["survey", "button"]))]).toEqual(["survey"]);
});
