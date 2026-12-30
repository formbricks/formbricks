import { describe, expect, test } from "vitest";
import { highlightCandidates, highlightedItem, isFreshList } from "./picker-highlight";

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

describe("highlightCandidates", () => {
  const listed = ["https://app.test/pricing", "https://app.test/signup"];

  test("the search's results, as cmdk item values, without the unavailable ones", () => {
    expect(
      highlightCandidates({ listed, isUnavailable: (value) => value.endsWith("pricing"), fresh: true })
    ).toEqual(["option:https://app.test/signup"]);
  });

  test("none while the list still holds an earlier search's results", () => {
    expect(highlightCandidates({ listed, isUnavailable: () => false, fresh: false })).toEqual([]);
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
