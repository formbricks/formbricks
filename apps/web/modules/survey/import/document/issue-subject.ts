import { cutText } from "@/lib/utils/cut-text";
import type { TSurveyImportIssuePlace } from "../types";
import type { TDocumentModel } from "./model";
import { type TDocumentPlannedEntry, collapseWhitespace } from "./plan-checks";

/** The most characters of a question's text a report line quotes. */
export const REPORTED_QUESTION_TEXT_CHARS = 60;

/**
 * Where a line of the file is, from its key: `R5` is row 5 of a sheet, `P12` paragraph 12 of a text,
 * `T1R2` row 2 of its first table. Undefined for a key of no such shape.
 */
export const readDocumentPlace = (lineKey: string): TSurveyImportIssuePlace | undefined => {
  const match = /^(?:R(?<row>\d+)|P(?<paragraph>\d+)|T(?<table>\d+)R(?<tableRow>\d+))$/.exec(lineKey);
  if (!match?.groups) return undefined;
  const { row, paragraph, table, tableRow } = match.groups;
  if (row !== undefined) return { kind: "row", row: Number(row) };
  if (paragraph !== undefined) return { kind: "paragraph", paragraph: Number(paragraph) };
  return { kind: "table_row", table: Number(table), row: Number(tableRow) };
};

const quoted = (text: string | undefined): string | undefined => {
  const collapsed = collapseWhitespace(text ?? "");
  return collapsed === "" ? undefined : cutText(collapsed, REPORTED_QUESTION_TEXT_CHARS, "…");
};

/**
 * A question number as questionnaires write one (ENG-7429): a few letters and a number, with sub-numbers
 * and a trailing letter (`Q12`, `B4`, `12`, `3.1`, `S2a`), and the punctuation that may follow it (`Q12.`,
 * `B4)`, `5:`). Bounded, so a long cell costs nothing to test. At the start of a text a space follows it:
 * after its punctuation (`1. How…`), or straight after a number with letters (`Q12 How…`), so neither
 * "12 months ago, …" nor "2.5 hours…" starts with a number.
 */
const NUMBER = String.raw`[A-Za-z]{0,4}\d{1,4}(?:[._-]\d{1,4}){0,3}[a-z]?`;
const NAMED_NUMBER = String.raw`[A-Za-z]{1,4}\d{1,4}(?:[._-]\d{1,4}){0,3}[a-z]?`;
const WHOLE_NUMBER = new RegExp(String.raw`^(${NUMBER})[.):]?$`, "u");
const LEADING_NUMBER = new RegExp(String.raw`^(?:(${NUMBER})[.):]\s+|(${NAMED_NUMBER})\s+)(\S.*)$`, "su");

/**
 * The number a line of the file gives its question, and the text after it: the line's first cell when
 * the cell is that number alone (a sheet's ID column, a table's first column), else the number the
 * line's text starts with (a Word paragraph, its numbering included). A line that starts with no number
 * keeps its text whole.
 */
export const readLineNumber = (cells: ReadonlyArray<{ text: string }>): { label?: string; text: string } => {
  const texts = cells.map((cell) => collapseWhitespace(cell.text)).filter((text) => text !== "");
  if (texts.length === 0) return { text: "" };
  const [first, ...rest] = texts;
  const whole = rest.length > 0 ? WHOLE_NUMBER.exec(first) : null;
  if (whole) return { label: whole[1], text: rest.join(" ") };
  const joined = texts.join(" ");
  const leading = LEADING_NUMBER.exec(joined);
  return leading ? { label: leading[1] ?? leading[2], text: leading[3] } : { text: joined };
};

/**
 * What a report line names its question by (ENG-7070): where it starts in the file, the ID the file
 * gives it, and its text, so the user can find it without reading keys like `R5`. The ID is the one
 * the AI read for the question, else the number its line starts with, so a skipped question (which has no
 * entry) is still named the way the file names it (ENG-7429). The text is the question's headline in the
 * default language, or, for a question the import could not read, the file's own line after its number.
 */
export const describeDocumentQuestion = (
  ref: string,
  {
    entries,
    model,
    defaultLanguage,
  }: {
    entries: ReadonlyArray<Pick<TDocumentPlannedEntry, "ref" | "label" | "headline">>;
    model: Pick<TDocumentModel, "lines">;
    defaultLanguage: string;
  }
): { label?: string; place?: TSurveyImportIssuePlace; questionText?: string } => {
  const entry = entries.find((candidate) => candidate.ref === ref);
  const place = readDocumentPlace(ref);
  const line = model.lines.find((candidate) => candidate.key === ref);
  const fromLine = line ? readLineNumber(line.cells) : { text: "" };
  const label = entry?.label ?? fromLine.label;
  const questionText = quoted(entry?.headline.get(defaultLanguage)) ?? quoted(fromLine.text);
  return {
    ...(label ? { label } : {}),
    ...(place ? { place } : {}),
    ...(questionText ? { questionText } : {}),
  };
};
