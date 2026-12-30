import { describe, expect, test } from "vitest";
import { highlightedItem, isFreshList, pickerRows } from "./picker-highlight";

const typed = (leads: boolean, offered = true) => ({ item: "typed:app", leads, offered });
const options = ["option:https://app.test/pricing", "option:https://app.test/signup"];
const untouched = { value: "", needle: "" };

describe("highlightedItem", () => {
  test("a keystroke highlights the typed text where it leads (a partial-match rule)", () => {
    expect(highlightedItem({ moved: untouched, needle: "app", typed: typed(true), options })).toBe(
      "typed:app"
    );
  });

  test("a keystroke highlights the first listed option on an exact rule", () => {
    expect(highlightedItem({ moved: untouched, needle: "app", typed: typed(false), options })).toBe(
      "option:https://app.test/pricing"
    );
  });

  test("typed text that is not offered never leads", () => {
    expect(highlightedItem({ moved: untouched, needle: "app", typed: typed(true, false), options })).toBe(
      "option:https://app.test/pricing"
    );
  });

  test("with nothing listed the typed text is highlighted, else nothing", () => {
    expect(highlightedItem({ moved: untouched, needle: "app", typed: typed(false), options: [] })).toBe(
      "typed:app"
    );
    expect(
      highlightedItem({ moved: untouched, needle: "app", typed: typed(false, false), options: [] })
    ).toBe("");
  });

  test("a highlight the arrow keys moved wins until the search changes", () => {
    const moved = { value: "option:https://app.test/signup", needle: "app" };
    expect(highlightedItem({ moved, needle: "app", typed: typed(true), options })).toBe(
      "option:https://app.test/signup"
    );
    expect(highlightedItem({ moved, needle: "appl", typed: typed(true), options })).toBe("typed:app");
  });
});

describe("pickerRows", () => {
  const listed = [
    { value: "https://app.test/pricing", label: "Pricing" },
    { value: "https://app.test/signup", label: "Signup" },
  ];
  const base = {
    listed,
    selected: [] as string[],
    multiple: false,
    labelOf: (value: string) => `label of ${value}`,
    isUnavailable: () => false,
    fresh: true,
  };

  test("a multi-select lists a ticked value the search did not return first, but never highlights it", () => {
    const rows = pickerRows({ ...base, multiple: true, selected: ["https://ticked.test"] });
    expect(rows.shown.map((option) => option.value)).toEqual([
      "https://ticked.test",
      "https://app.test/pricing",
      "https://app.test/signup",
    ]);
    expect(rows.shown[0].label).toBe("label of https://ticked.test");
    expect(rows.candidates).toEqual(["option:https://app.test/pricing", "option:https://app.test/signup"]);
  });

  test("a single pick lists only the search's results", () => {
    expect(pickerRows({ ...base, selected: ["https://ticked.test"] }).shown).toEqual(listed);
  });

  test("an unavailable value is listed but not highlighted", () => {
    const rows = pickerRows({ ...base, isUnavailable: (value) => value.endsWith("pricing") });
    expect(rows.shown).toEqual(listed);
    expect(rows.candidates).toEqual(["option:https://app.test/signup"]);
  });

  test("nothing is highlighted while the list holds an earlier search's results", () => {
    expect(pickerRows({ ...base, fresh: false }).candidates).toEqual([]);
  });
});

describe("isFreshList", () => {
  const caughtUp = { loads: true, needle: "app", searched: "app", previousShown: false };

  test("fixed options always answer the search", () => {
    expect(isFreshList({ ...caughtUp, loads: false, searched: "", previousShown: true })).toBe(true);
  });

  test("loaded results answer it once the debounced search caught up and they are its own", () => {
    expect(isFreshList(caughtUp)).toBe(true);
    expect(isFreshList({ ...caughtUp, searched: "ap" })).toBe(false);
    expect(isFreshList({ ...caughtUp, previousShown: true })).toBe(false);
  });
});
