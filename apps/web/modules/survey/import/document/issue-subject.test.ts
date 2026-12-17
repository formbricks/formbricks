import { describe, expect, test } from "vitest";
import { SURVEY_IMPORT_REPORTED_QUESTION_TEXT_CHARS } from "../limits";
import { describeDocumentQuestion, readDocumentPlace, readLineNumber } from "./issue-subject";
import type { TDocumentPlannedEntry } from "./plan-checks";

type TEntry = Pick<TDocumentPlannedEntry, "ref" | "label" | "headline">;

const entry = (ref: string, headline: string | null, label: string | null = null): TEntry => ({
  ref,
  label,
  headline: new Map(headline === null ? [] : [["en-US", headline]]),
});

const model = {
  lines: [
    {
      key: "R5",
      cells: [
        { key: "A5", text: "Q5" },
        { key: "B5", text: "Draw your  favourite\nshelf" },
      ],
    },
  ],
};

describe("readDocumentPlace", () => {
  test.each([
    ["R5", { kind: "row", row: 5 }],
    ["P12", { kind: "paragraph", paragraph: 12 }],
    ["T1R2", { kind: "table_row", table: 1, row: 2 }],
  ])("reads %s", (key, place) => {
    expect(readDocumentPlace(key)).toEqual(place);
  });

  test.each(["", "Q5", "R", "R5C2", "T1", "xR5", "R5 "])("gives nothing for %j", (key) => {
    expect(readDocumentPlace(key)).toBeUndefined();
  });
});

describe("describeDocumentQuestion", () => {
  const from = (entries: TEntry[]) => ({ entries, model, defaultLanguage: "en-US" });

  test("names a question by its place, its line's number and its headline in the default language", () => {
    expect(describeDocumentQuestion("R5", from([entry("R5", "How often do you visit?")]))).toEqual({
      label: "Q5",
      place: { kind: "row", row: 5 },
      questionText: "How often do you visit?",
    });
  });

  test("adds the ID the file gives the question", () => {
    expect(describeDocumentQuestion("R5", from([entry("R5", "How often?", "03")]))).toMatchObject({
      label: "03",
    });
  });

  test("names a question the import could not read by the file's own line, its number apart", () => {
    // A skipped question has no entry, or one with no headline: its line is all there is to go by.
    const expected = {
      label: "Q5",
      place: { kind: "row", row: 5 },
      questionText: "Draw your favourite shelf",
    };
    expect(describeDocumentQuestion("R5", from([]))).toEqual(expected);
    expect(describeDocumentQuestion("R5", from([entry("R5", null)]))).toEqual(expected);
  });

  test("the ID the AI read wins over the number the line starts with", () => {
    expect(describeDocumentQuestion("R5", from([entry("R5", "Shelf?", "VIS05")]))).toMatchObject({
      label: "VIS05",
      questionText: "Shelf?",
    });
  });

  test("names a skipped Word paragraph by the number its text starts with", () => {
    const paragraphs = {
      lines: [{ key: "P7", cells: [{ key: "P7", text: "B4) Click on the shelf you looked at first." }] }],
    };
    expect(
      describeDocumentQuestion("P7", { entries: [], model: paragraphs, defaultLanguage: "en-US" })
    ).toEqual({
      label: "B4",
      place: { kind: "paragraph", paragraph: 7 },
      questionText: "Click on the shelf you looked at first.",
    });
  });

  test("cuts a long text, and never splits an emoji", () => {
    const long = `${"a".repeat(SURVEY_IMPORT_REPORTED_QUESTION_TEXT_CHARS - 2)}😀 and more`;
    const { questionText } = describeDocumentQuestion("R5", from([entry("R5", long)]));
    expect(questionText).toBe(`${"a".repeat(SURVEY_IMPORT_REPORTED_QUESTION_TEXT_CHARS - 2)}…`);
  });

  test("gives nothing for a line it cannot place and has no text for", () => {
    expect(describeDocumentQuestion("X1", from([]))).toEqual({});
  });
});

describe("readLineNumber", () => {
  const cells = (...texts: string[]) => texts.map((text) => ({ text }));

  test.each([
    ["Q12. How often?", "Q12", "How often?"],
    ["B4) Click the shelf", "B4", "Click the shelf"],
    ["5: Your age", "5", "Your age"],
    ["Q12 How often?", "Q12", "How often?"],
    ["3.1. Which store?", "3.1", "Which store?"],
    ["S2a. Which store?", "S2a", "Which store?"],
  ])("reads the number %j starts with", (text, label, rest) => {
    expect(readLineNumber(cells(text))).toEqual({ label, text: rest });
  });

  test.each([
    "How often?",
    "12 months ago, did you visit?",
    "2.5 hours a week is enough",
    "COVID19 vaccines: have you had one?",
    "Q12",
    "Q12.",
  ])("reads no number off %j, which keeps its text whole", (text) => {
    expect(readLineNumber(cells(text))).toEqual({ text });
  });

  test("reads a first cell that is a number alone, the rest of the line its text", () => {
    expect(readLineNumber(cells("A1.", "Your  name", "Text"))).toEqual({
      label: "A1",
      text: "Your name Text",
    });
    expect(readLineNumber(cells("12", "How old are you?"))).toEqual({
      label: "12",
      text: "How old are you?",
    });
    expect(readLineNumber(cells("Name", "Your name"))).toEqual({ text: "Name Your name" });
  });

  test("an empty line has no number and no text", () => {
    expect(readLineNumber(cells(" ", ""))).toEqual({ text: "" });
  });
});
