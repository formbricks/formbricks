import { describe, expect, test } from "vitest";
import {
  createMoveGate,
  enterTakesTyped,
  highlightableItems,
  highlightedItem,
  isFreshList,
  movesHighlight,
  pickerRows,
} from "./picker-highlight";

const typed = (leads: boolean, offered = true) => ({ item: "typed:app", leads, offered });
const options = ["option:https://app.test/pricing", "option:https://app.test/signup"];
const untouched = { value: "", needle: "" };
const rendered = ["typed:app", ...options];

describe("highlightedItem", () => {
  test("a keystroke highlights the typed text where it leads (a partial-match rule)", () => {
    expect(highlightedItem({ moved: untouched, needle: "app", typed: typed(true), options, rendered })).toBe(
      "typed:app"
    );
  });

  test("a keystroke highlights the first listed option on an exact rule", () => {
    expect(highlightedItem({ moved: untouched, needle: "app", typed: typed(false), options, rendered })).toBe(
      "option:https://app.test/pricing"
    );
  });

  test("the listed option the typed text names is highlighted, unless offered typed text leads or the user moved", () => {
    const listed = ["option:email", "option:mail"];
    for (const leads of [true, false]) {
      expect(
        highlightedItem({
          moved: untouched,
          needle: "mail",
          typed: { item: "typed:mail", leads, offered: false },
          exact: "option:mail",
          options: listed,
          rendered: listed,
        })
      ).toBe("option:mail");
    }
    expect(
      highlightedItem({
        moved: untouched,
        needle: "email",
        typed: { item: "typed:email", leads: true, offered: true },
        exact: "option:Email",
        options: ["option:Email"],
        rendered: ["typed:email", "option:Email"],
      })
    ).toBe("typed:email");
    expect(
      highlightedItem({
        moved: { value: "option:email", needle: "mail" },
        needle: "mail",
        typed: typed(true),
        exact: "option:mail",
        options: listed,
        rendered: listed,
      })
    ).toBe("option:email");
  });

  test("typed text that is not offered never leads", () => {
    expect(
      highlightedItem({ moved: untouched, needle: "app", typed: typed(true, false), options, rendered })
    ).toBe("option:https://app.test/pricing");
  });

  test("with nothing listed the typed text is highlighted, else nothing", () => {
    expect(
      highlightedItem({ moved: untouched, needle: "app", typed: typed(false), options: [], rendered })
    ).toBe("typed:app");
    expect(
      highlightedItem({
        moved: untouched,
        needle: "app",
        typed: typed(false, false),
        options: [],
        rendered: [],
      })
    ).toBe("");
  });

  test("a highlight the arrow keys moved wins until the search changes", () => {
    const moved = { value: "option:https://app.test/signup", needle: "app" };
    expect(highlightedItem({ moved, needle: "app", typed: typed(true), options, rendered })).toBe(
      "option:https://app.test/signup"
    );
    expect(highlightedItem({ moved, needle: "appl", typed: typed(true), options, rendered })).toBe(
      "typed:app"
    );
  });

  test("a moved highlight whose row is gone gives way to the default", () => {
    const moved = { value: "option:https://app.test/gone", needle: "app" };
    expect(highlightedItem({ moved, needle: "app", typed: typed(false), options, rendered })).toBe(
      "option:https://app.test/pricing"
    );
  });

  test("a moved highlight on a row that is listed but never a candidate stays", () => {
    const moved = { value: "option:https://ticked.test", needle: "app" };
    expect(
      highlightedItem({
        moved,
        needle: "app",
        typed: typed(false),
        options,
        rendered: [...rendered, "option:https://ticked.test"],
      })
    ).toBe("option:https://ticked.test");
  });
});

describe("highlightableItems", () => {
  const shown = [
    { value: "https://ticked.test", label: "Ticked" },
    { value: "https://app.test/pricing", label: "Pricing" },
    { value: "https://app.test/greyed", label: "Greyed" },
  ];
  const isUnavailable = (value: string) => value.endsWith("greyed");

  test("the offered typed item, then every pickable shown row, ticked ones included", () => {
    expect(highlightableItems({ loading: false, typed: "typed:app", shown, isUnavailable })).toEqual([
      "typed:app",
      "option:https://ticked.test",
      "option:https://app.test/pricing",
    ]);
    expect(highlightableItems({ loading: false, typed: undefined, shown, isUnavailable })).toEqual([
      "option:https://ticked.test",
      "option:https://app.test/pricing",
    ]);
  });

  test("nothing while the list loads", () => {
    expect(highlightableItems({ loading: true, typed: "typed:app", shown, isUnavailable })).toEqual([]);
  });
});

describe("createMoveGate", () => {
  test("a held gate stays open across microtasks until released, for a pointer move", async () => {
    const gate = createMoveGate();
    gate.hold();
    await Promise.resolve();
    expect(gate.take()).toBe(true);
    gate.hold();
    gate.release();
    expect(gate.take()).toBe(false);
  });

  test("lets through only the change that follows a user move, once", () => {
    const gate = createMoveGate();
    expect(gate.take()).toBe(false);
    gate.open();
    expect(gate.take()).toBe(true);
    expect(gate.take()).toBe(false);
  });

  test("closes at the end of the task when the move changed nothing", async () => {
    const gate = createMoveGate();
    gate.open();
    await Promise.resolve();
    expect(gate.take()).toBe(false);
  });
});

describe("movesHighlight", () => {
  test("the arrows, Home, End and Ctrl+N/J/P/K move it; typing does not", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) expect(movesHighlight(key, false)).toBe(true);
    for (const key of ["n", "j", "p", "k"]) expect(movesHighlight(key, true)).toBe(true);
    for (const key of ["n", "a", "Enter", "Backspace"]) expect(movesHighlight(key, false)).toBe(false);
  });
});

describe("enterTakesTyped", () => {
  const base = {
    typedIsNew: false,
    typedLeads: false,
    typedAccepted: true,
    needle: "banana",
    highlighted: "",
    shownCount: 2,
  };

  test("an offered typed value with nothing else listed", () => {
    expect(enterTakesTyped({ ...base, typedIsNew: true, shownCount: 0 })).toBe(true);
    expect(enterTakesTyped({ ...base, typedIsNew: true, highlighted: "typed:banana" })).toBe(false);
  });

  test("on a partial-match rule, the typed text while nothing is highlighted, even if an old list holds it", () => {
    expect(enterTakesTyped({ ...base, typedLeads: true })).toBe(true);
    expect(enterTakesTyped({ ...base, typedLeads: true, highlighted: "option:banana" })).toBe(false);
    expect(enterTakesTyped({ ...base, typedLeads: true, needle: "" })).toBe(false);
  });

  test("never typed text the property cannot take: an enum, or a value greyed as unavailable", () => {
    expect(enterTakesTyped({ ...base, typedLeads: true, typedAccepted: false })).toBe(false);
  });

  test("an exact rule with an unhighlighted list takes nothing", () => {
    expect(enterTakesTyped(base)).toBe(false);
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
    needle: "",
  };

  test("the typed text names an option by its value or its shown label, the same case first", () => {
    expect(pickerRows({ ...base, needle: "Signup" }).exact).toBe("option:https://app.test/signup");
    expect(pickerRows({ ...base, needle: "https://app.test/pricing" }).exact).toBe(
      "option:https://app.test/pricing"
    );
    expect(pickerRows({ ...base, needle: "signup" }).exact).toBe("option:https://app.test/signup");
    const cased = [
      { value: "a", label: "mail" },
      { value: "b", label: "Mail" },
    ];
    expect(pickerRows({ ...base, listed: cased, needle: "Mail" }).exact).toBe("option:b");
    expect(pickerRows({ ...base, needle: "sign" }).exact).toBeUndefined();
    expect(pickerRows({ ...base, listed: [{ value: "x", label: "" }], needle: "" }).exact).toBeUndefined();
    const valueFirst = [
      { value: "a", label: "pricing" },
      { value: "pricing", label: "Pricing page" },
    ];
    expect(pickerRows({ ...base, listed: valueFirst, needle: "pricing" }).exact).toBe("option:pricing");
  });

  test("an option that cannot be highlighted is never the one the typed text names", () => {
    expect(pickerRows({ ...base, needle: "Signup", fresh: false }).exact).toBeUndefined();
    expect(
      pickerRows({ ...base, needle: "Signup", isUnavailable: (value) => value.endsWith("signup") }).exact
    ).toBeUndefined();
  });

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
