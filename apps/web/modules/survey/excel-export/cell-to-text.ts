import type { TSurvey } from "@formbricks/types/surveys/types";
import { escapeHtml } from "@/lib/utils/escape-html";
import { createRecallTokenPattern, recallToHeadline } from "@/lib/utils/recall";
import { neutralize } from "@/modules/survey/import/core/sanitize-text";
import { RECALL_LABELS_MAX, createLabelMatcher } from "./label-matcher";

/** An edited cell read back into a survey text: plain or rich, `@Label`s turned back into recall tokens. */

// A complete recall token, the shape the editor reads and `recallToHeadline` renders — one source with
// the rest of recall (workflow Variable paths included). `.replace()`/`.matchAll()` only: `.test()`/
// `.exec()` would carry `lastIndex` across calls on this shared instance.
const RECALL_TOKEN = createRecallTokenPattern();

/** Why an edited text's `@Label`s can't be read back into the recalls they show; see `getRecallLabels`. */
export type TRecallLabelsRefusal = "too_many_recalls" | "ambiguous_recalls";

/**
 * Each recall token the stored text holds, by the `@Label` the export showed it as; or why the cell can't
 * be read back without turning a recall into another: past `RECALL_LABELS_MAX` distinct labels, or two
 * different recalls shown as one label (one question recalled with two fallbacks, or two questions with
 * one headline), which a cell can't tell apart.
 */
export const getRecallLabels = (
  stored: string,
  survey: TSurvey,
  textKey: string
): { labels: Map<string, string> } | { refusal: TRecallLabelsRefusal } => {
  const labels = new Map<string, string>();
  for (const [token] of stored.matchAll(RECALL_TOKEN)) {
    const label = recallToHeadline({ default: token, [textKey]: token }, survey, false, textKey)[textKey];
    if (!label || label === token) continue;
    const known = labels.get(label);
    if (known !== undefined) {
      if (known !== token) return { refusal: "ambiguous_recalls" };
      continue;
    }
    if (labels.size === RECALL_LABELS_MAX) return { refusal: "too_many_recalls" };
    labels.set(label, token);
  }
  return { labels };
};

/**
 * A cell's text split around the `@Label`s of the recalls the stored text had: each label becomes its
 * token again. The leftmost label wins, and the longest one where two start together, so `@Name` never
 * takes the start of `@Name of company`. One linear pass (`createLabelMatcher`).
 */
const splitRecalls = (text: string, labels: ReadonlyMap<string, string>): ({ token: string } | string)[] => {
  if (labels.size === 0) return [text];
  const longest = createLabelMatcher([...labels.keys()])(text);
  const parts: ({ token: string } | string)[] = [];
  let from = 0;
  for (let index = 0; index < text.length; ) {
    const length = longest[index];
    if (length === 0) {
      index += 1;
      continue;
    }
    if (index > from) parts.push(text.slice(from, index));
    parts.push({ token: labels.get(text.slice(index, index + length)) ?? "" });
    index += length;
    from = index;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
};

export const toLines = (cell: string): string[] =>
  cell
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** A rich text from a plain cell: one paragraph per non-empty line, the text escaped, recalls as tokens. */
export const toParagraphs = (cell: string, labels: ReadonlyMap<string, string>): string =>
  toLines(cell)
    .map(
      (line) =>
        `<p>${splitRecalls(line, labels)
          .map((part) => (typeof part === "string" ? escapeHtml(part) : part.token))
          .join("")}</p>`
    )
    .join("");

/**
 * A plain text from a cell, recalls as tokens. A cell holds what the reviewer typed, never HTML, so it
 * is not parsed as such: a text that would render as markup (survey-ui renders a string that parses
 * into elements as HTML) gets its `<` replaced, so it shows as typed.
 *
 * Telling that parses the text, on the server's thread. `markup` remembers each distinct text's answer:
 * a sheet can repeat one long string in every cell at the cost of one shared string, and each distinct
 * text is then parsed once, so what is parsed is bounded by the shared strings part (10 MB).
 */
export const toPlainText = (
  cell: string,
  labels: ReadonlyMap<string, string>,
  markup: Map<string, { text: string; escaped: boolean }>
): { text: string; escaped: boolean } => {
  const text = splitRecalls(toLines(cell).join(" "), labels)
    .map((part) => (typeof part === "string" ? part : part.token))
    .join("");
  let shown = markup.get(text);
  if (shown === undefined) {
    shown = neutralize(text);
    markup.set(text, shown);
  }
  return shown;
};
