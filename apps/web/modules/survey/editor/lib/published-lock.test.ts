import { describe, expect, test } from "vitest";
import {
  getDateFormatLockViolations,
  getPublishedLockViolations,
} from "@formbricks/types/surveys/published-lock";
import { getElementLock, isDateFormatLocked } from "./published-lock";

const choice = (id: string, text: string, code?: string) => ({ id, label: { default: text }, code });

const element = (overrides: Record<string, unknown> = {}) => ({
  id: "q-one",
  type: "multipleChoiceSingle",
  code: "q1",
  headline: { default: "Pick" },
  choices: [choice("a", "Apple", "1"), choice("b", "Banana", "2"), choice("other", "Other", "98")],
  ...overrides,
});

const survey = (status: string, elements: Record<string, unknown>[]) => ({
  status,
  blocks: [{ id: "block-1", name: "Block 1", elements }],
});

describe("getElementLock", () => {
  test("locks nothing while the persisted survey is a draft", () => {
    const lock = getElementLock(survey("draft", [element()]), "q-one");
    expect(lock.isActive).toBe(false);
    expect(lock.isCodeLocked).toBe(false);
    expect(lock.isTypeLocked).toBe(false);
    expect(lock.isOptionLocked("choices", "a")).toBe(false);
    expect(lock.isOptionTextLocked("choices", "a", "default")).toBe(false);
  });

  test.each(["inProgress", "paused", "completed", "scheduled"])(
    "locks codes, type, option text and option deletion once the persisted survey is %s",
    (status) => {
      const lock = getElementLock(survey(status, [element()]), "q-one");
      expect(lock.isActive).toBe(true);
      expect(lock.isCodeLocked).toBe(true);
      expect(lock.isTypeLocked).toBe(true);
      expect(lock.isOptionLocked("choices", "a")).toBe(true);
      expect(lock.isOptionTextLocked("choices", "a", "default")).toBe(true);
      expect(lock.isAnswerCodeLocked("choices", "b")).toBe(true);
    }
  );

  test("a question or option added since the last save stays editable", () => {
    const published = survey("inProgress", [element()]);
    const newQuestion = getElementLock(published, "q-new");
    expect(newQuestion.isActive).toBe(true);
    expect(newQuestion.isCodeLocked).toBe(false);
    expect(newQuestion.isTypeLocked).toBe(false);

    const lock = getElementLock(published, "q-one");
    expect(lock.isOptionLocked("choices", "added-later")).toBe(false);
    expect(lock.isOptionTextLocked("choices", "added-later", "default")).toBe(false);
    expect(lock.isAnswerCodeLocked("choices", "added-later")).toBe(false);
  });

  test("a code or translation that was never set can still be set", () => {
    const published = survey("inProgress", [
      element({ code: undefined, choices: [{ id: "a", label: { default: "Apple", de: "" } }] }),
    ]);
    const lock = getElementLock(published, "q-one");
    expect(lock.isCodeLocked).toBe(false);
    expect(lock.isAnswerCodeLocked("choices", "a")).toBe(false);
    expect(lock.isOptionTextLocked("choices", "a", "default")).toBe(true);
    expect(lock.isOptionTextLocked("choices", "a", "de")).toBe(false);
    expect(lock.isOptionLocked("choices", "a")).toBe(true);
  });

  test("matrix rows and columns lock like options", () => {
    const matrix = {
      id: "q-grid",
      type: "matrix",
      code: "q2",
      rows: [{ id: "r1", label: { default: "Row" }, code: "1" }],
      columns: [{ id: "c1", label: { default: "Col" }, code: "1" }],
    };
    const lock = getElementLock(survey("paused", [matrix]), "q-grid");
    expect(lock.isOptionLocked("rows", "r1")).toBe(true);
    expect(lock.isOptionTextLocked("columns", "c1", "default")).toBe(true);
    expect(lock.isOptionLocked("rows", "r2")).toBe(false);
  });

  test("agrees with the server lock: what the editor leaves open is accepted, what it locks is refused", () => {
    const stored = survey("inProgress", [element()]);
    const lock = getElementLock(stored, "q-one");

    const withNewOption = survey("inProgress", [
      element({ choices: [...element().choices, choice("c", "Cherry", "3")] }),
    ]);
    expect(getPublishedLockViolations(stored, withNewOption)).toEqual([]);

    const cases = [
      { locked: lock.isCodeLocked, kind: "question_code_changed", edit: element({ code: "renamed" }) },
      {
        locked: lock.isTypeLocked,
        kind: "question_type_changed",
        edit: element({ type: "multipleChoiceMulti" }),
      },
      {
        locked: lock.isOptionTextLocked("choices", "a", "default"),
        kind: "option_text_changed",
        edit: element({ choices: [choice("a", "Apricot", "1"), ...element().choices.slice(1)] }),
      },
      {
        locked: lock.isOptionLocked("choices", "a"),
        kind: "option_deleted",
        edit: element({ choices: element().choices.slice(1) }),
      },
      {
        locked: lock.isAnswerCodeLocked("choices", "a"),
        kind: "answer_code_changed",
        edit: element({ choices: [choice("a", "Apple", "9"), ...element().choices.slice(1)] }),
      },
    ];
    for (const { locked, kind, edit } of cases) {
      expect(locked).toBe(true);
      expect(getPublishedLockViolations(stored, survey("inProgress", [edit])).map((v) => v.kind)).toContain(
        kind
      );
    }
  });

  test("an option text the editor unlocked is open, and the server accepts its new text (ADR 0069)", () => {
    const stored = survey("inProgress", [element()]);
    const unlockedOptionTexts = [
      { elementId: "q-one", list: "choices" as const, optionId: "a", language: "default" },
    ];
    const lock = getElementLock(stored, "q-one", unlockedOptionTexts);

    expect(lock.isOptionTextLocked("choices", "a", "default")).toBe(false);
    expect(lock.isOptionTextLocked("choices", "b", "default")).toBe(true);

    const renamed = survey("inProgress", [
      element({ choices: [choice("a", "Apricot", "1"), ...element().choices.slice(1)] }),
    ]);
    expect(getPublishedLockViolations(stored, renamed, { unlockedOptionTexts })).toEqual([]);
  });
});

describe("isDateFormatLocked", () => {
  const dateElement = element({ id: "q-date", type: "date", format: "M-d-y", choices: undefined });

  test("leaves the order editable while the survey has no responses", () => {
    expect(isDateFormatLocked(survey("inProgress", [dateElement]), "q-date", 0)).toBe(false);
  });

  test("locks the order of a saved date question once the survey has responses", () => {
    expect(isDateFormatLocked(survey("inProgress", [dateElement]), "q-date", 3)).toBe(true);
    expect(isDateFormatLocked(survey("draft", [dateElement]), "q-date", 1)).toBe(true);
  });

  test("leaves a date question added since the last save editable", () => {
    expect(isDateFormatLocked(survey("inProgress", [dateElement]), "q-new", 3)).toBe(false);
    expect(isDateFormatLocked(null, "q-date", 3)).toBe(false);
  });

  test("leaves the order of a question converted to a date editable", () => {
    expect(isDateFormatLocked(survey("draft", [element({ id: "q-date" })]), "q-date", 2)).toBe(false);
  });

  // The editor disables the order exactly where the server would refuse a changed one (CODING_STANDARDS
  // "Quality Checklist": a rule enforced in two places is kept equal by a test).
  test.each([
    ["a saved date question", [dateElement]],
    ["a question converted to a date", [element({ id: "q-date" })]],
    ["a date question added since the last save", []],
  ])("locks the order of %s exactly when the server refuses changing it", (_case, storedElements) => {
    const stored = survey("inProgress", storedElements);
    const reordered = survey("inProgress", [{ ...dateElement, format: "y-M-d" }]);
    expect(isDateFormatLocked(stored, "q-date", 1)).toBe(
      getDateFormatLockViolations(stored, reordered).length > 0
    );
  });
});
