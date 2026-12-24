import {
  type TestElement,
  apple,
  banana,
  kinds,
  matrix,
  option,
  single,
  survey,
} from "./__mocks__/published-lock-fixtures";
import { describe, expect, test } from "vitest";
import { MAX_EARLIER_LABELS_PER_LANGUAGE } from "./earlier-labels";
import {
  PUBLISHED_SURVEY_LOCKED_ERROR_CODE,
  describePublishedLockViolations,
  getDateFormatLockViolations,
  getPublishedLockViolations,
  parsePublishedLockErrorMessage,
} from "./published-lock";

describe("getPublishedLockViolations: unlocked option texts (ADR 0069)", () => {
  const stored = survey("inProgress", single(), matrix());
  const unlock = (
    elementId: string,
    list: "choices" | "rows" | "columns",
    optionId: string,
    language: string
  ) => ({
    elementId,
    list,
    optionId,
    language,
  });

  test("an unlocked text may change, and only that one", () => {
    const next = survey(
      "inProgress",
      single({
        choices: [
          option("a", { default: "Apples", de: "Äpfel" }, "1"),
          option("b", { default: "Bananas", de: "Banane" }, "2"),
        ],
      }),
      matrix()
    );
    const violations = getPublishedLockViolations(stored, next, {
      unlockedOptionTexts: [unlock("q1", "choices", "a", "de")],
    });
    expect(violations.map(({ kind, optionId, languageCode }) => ({ kind, optionId, languageCode }))).toEqual([
      { kind: "option_text_changed", optionId: "a", languageCode: "default" },
      { kind: "option_text_changed", optionId: "b", languageCode: "default" },
    ]);
  });

  test("an unlock names its list: unlocking a row leaves the column with the same id locked", () => {
    const sharedId = matrix({
      rows: [option("x", { default: "Price" }, "1")],
      columns: [option("x", { default: "Fair" }, "1")],
    });
    const next = survey(
      "inProgress",
      single(),
      matrix({
        rows: [option("x", { default: "Cost" }, "1")],
        columns: [option("x", { default: "Okay" }, "1")],
      })
    );
    expect(
      getPublishedLockViolations(survey("inProgress", single(), sharedId), next, {
        unlockedOptionTexts: [unlock("m1", "rows", "x", "default")],
      }).map((violation) => violation.path[violation.path.length - 4])
    ).toEqual(["columns"]);
  });

  test("an unlock does not allow emptying or dropping the text", () => {
    const next = survey(
      "inProgress",
      single({ choices: [option("a", { default: " " }, "1"), option("b", { default: "Banana" }, "2")] }),
      matrix()
    );
    expect(kinds(stored, next)).toEqual([
      "option_text_changed",
      "option_text_changed",
      "option_text_changed",
    ]);
    expect(
      getPublishedLockViolations(stored, next, {
        unlockedOptionTexts: [
          unlock("q1", "choices", "a", "default"),
          unlock("q1", "choices", "a", "de"),
          unlock("q1", "choices", "b", "de"),
        ],
      }).map(({ kind, optionId, languageCode, unlock: grantedUnlock }) => ({
        kind,
        at: `${optionId}.${languageCode}`,
        unlock: grantedUnlock,
      }))
    ).toEqual([
      { kind: "option_text_emptied", at: "a.default", unlock: undefined },
      { kind: "option_text_emptied", at: "a.de", unlock: undefined },
      { kind: "option_text_emptied", at: "b.de", unlock: undefined },
    ]);
  });

  test("an unlock lifts the text lock only, never the answer code", () => {
    const next = survey(
      "inProgress",
      single({ choices: [option("a", { default: "Apples", de: "Apfel" }, "7"), banana] }),
      matrix()
    );
    expect(
      getPublishedLockViolations(stored, next, {
        unlockedOptionTexts: [unlock("q1", "choices", "a", "default")],
      }).map((violation) => violation.kind)
    ).toEqual(["answer_code_changed"]);
  });

  test("a text another option of the question has or had in that language is refused", () => {
    const withEarlier = survey(
      "inProgress",
      single({
        choices: [{ ...apple, earlierLabels: { default: ["Pear"] } }, banana],
      })
    );
    const next = survey(
      "inProgress",
      single({ choices: [{ ...apple }, option("b", { default: "Pear", de: "Banane" }, "2")] })
    );
    expect(
      getPublishedLockViolations(withEarlier, next, {
        unlockedOptionTexts: [unlock("q1", "choices", "b", "default")],
      })
    ).toMatchObject([
      {
        kind: "option_text_reused",
        optionId: "b",
        languageCode: "default",
        text: "Pear",
        otherOptionText: "Apple",
        path: ["blocks", 0, "elements", 0, "choices", 1, "label", "default"],
      },
    ]);
  });

  test("swapping two texts in one save is refused, since old answers would match both options", () => {
    const next = survey(
      "inProgress",
      single({
        choices: [
          option("a", { default: "Banana", de: "Apfel" }, "1"),
          option("b", { default: "Apple", de: "Banane" }, "2"),
        ],
      })
    );
    expect(
      getPublishedLockViolations(survey("inProgress", single()), next, {
        unlockedOptionTexts: [
          unlock("q1", "choices", "a", "default"),
          unlock("q1", "choices", "b", "default"),
        ],
      }).map(({ kind, optionId }) => `${kind}:${optionId}`)
    ).toEqual(["option_text_reused:a", "option_text_reused:b"]);
  });

  test("a new option cannot take another option's earlier text either", () => {
    const withEarlier = survey(
      "inProgress",
      single({ choices: [{ ...apple, earlierLabels: { de: ["Birne"] } }, banana] })
    );
    const next = survey(
      "inProgress",
      single({ choices: [{ ...apple }, banana, option("c", { default: "Pear", de: "Birne" })] })
    );
    expect(kinds(withEarlier, next)).toEqual(["option_text_reused"]);
  });

  test("the same text in another language is not a reuse", () => {
    const withEarlier = survey(
      "inProgress",
      single({ choices: [{ ...apple, earlierLabels: { de: ["Pear"] } }, banana] })
    );
    const next = survey(
      "inProgress",
      single({ choices: [{ ...apple }, option("b", { default: "Pear", de: "Banane" }, "2")] })
    );
    expect(
      getPublishedLockViolations(withEarlier, next, {
        unlockedOptionTexts: [unlock("q1", "choices", "b", "default")],
      })
    ).toEqual([]);
  });

  test(`a rename past ${MAX_EARLIER_LABELS_PER_LANGUAGE} earlier texts in one language is refused`, () => {
    const full = Array.from({ length: MAX_EARLIER_LABELS_PER_LANGUAGE }, (_, index) => `Apple ${index}`);
    const atCap = survey(
      "inProgress",
      single({ choices: [{ ...apple, earlierLabels: { default: full } }, banana] })
    );
    const next = survey(
      "inProgress",
      single({ choices: [option("a", { default: "Apples", de: "Apfel" }, "1"), banana] })
    );
    expect(
      getPublishedLockViolations(atCap, next, {
        unlockedOptionTexts: [unlock("q1", "choices", "a", "default")],
      }).map((violation) => violation.kind)
    ).toEqual(["option_text_rename_limit"]);

    const belowCap = survey(
      "inProgress",
      single({ choices: [{ ...apple, earlierLabels: { default: full.slice(1) } }, banana] })
    );
    expect(
      getPublishedLockViolations(belowCap, next, {
        unlockedOptionTexts: [unlock("q1", "choices", "a", "default")],
      })
    ).toEqual([]);
  });
});

describe("refusal message", () => {
  test("round-trips through the marker so the editor can recognise it", () => {
    const violations = getPublishedLockViolations(
      survey("inProgress", single()),
      survey("inProgress", single({ code: "renamed" }))
    );
    const message = describePublishedLockViolations(violations);

    expect(message.startsWith(`${PUBLISHED_SURVEY_LOCKED_ERROR_CODE}: `)).toBe(true);
    expect(parsePublishedLockErrorMessage(message)).toBe(violations[0].message);
  });

  test("ignores any other error message", () => {
    expect(parsePublishedLockErrorMessage("This survey is archived.")).toBeNull();
  });
});

describe("getDateFormatLockViolations", () => {
  const date = (overrides: Record<string, unknown> = {}): TestElement => ({
    id: "d1",
    type: "date",
    headline: { default: "When?" },
    required: true,
    format: "M-d-y",
    ...overrides,
  });

  test("a changed order of a stored date question is a violation, whatever the status", () => {
    const violations = getDateFormatLockViolations(
      survey("draft", date()),
      survey("draft", date({ format: "d-M-y" }))
    );
    expect(violations).toEqual([
      expect.objectContaining({
        kind: "date_format_changed",
        elementId: "d1",
        path: ["blocks", 0, "elements", 0, "format"],
      }),
    ]);
  });

  test("the display type, a new date question and a deleted one are free", () => {
    expect(
      getDateFormatLockViolations(
        survey("inProgress", date()),
        survey("inProgress", date({ displayType: "dropdowns" }), date({ id: "d2", format: "y-M-d" }))
      )
    ).toEqual([]);
    expect(getDateFormatLockViolations(survey("inProgress", date()), survey("inProgress"))).toEqual([]);
  });

  test("a save that leaves blocks out changes no order", () => {
    expect(getDateFormatLockViolations(survey("draft", date()), { blocks: undefined } as never)).toEqual([]);
  });

  test("a question whose type changed is left to the published lock", () => {
    expect(
      getDateFormatLockViolations(survey("draft", date()), survey("draft", single({ id: "d1" })))
    ).toEqual([]);
  });
});
