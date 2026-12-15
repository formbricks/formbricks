import { getTextContent } from "@formbricks/types/surveys/validation";
import { SURVEY_IMPORT_MAX_FILE_BYTES } from "@/modules/survey/import/limits";

/**
 * The question, and the option, a refused field belongs to, so the import dialog can name them by their
 * text instead of the server's path and ids (ENG-7067). A text the file leaves out (the missing headline
 * being refused) is `null`, and the dialog names it by its position instead: the question's number across
 * the whole survey, the option's within its question.
 */
export type TFieldProblemTarget = {
  question: { text: string | null; position: number };
  option: { text: string | null; position: number } | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A path segment that is a list index: digits only, so `"1e3"` or `""` is no index. */
const toIndex = (segment: string | undefined): number | null =>
  segment !== undefined && /^\d+$/.test(segment) ? Number(segment) : null;

const at = (list: unknown, index: number | null): unknown =>
  Array.isArray(list) && index !== null ? list[index] : undefined;

/**
 * A locale-keyed text as plain text, in the user's language (`de-DE`, or a code with the same base when
 * the survey's region differs), else the survey's default: the file keeps rich text as HTML, and the
 * dialog shows it as text only. `null` when none of them has any text.
 */
const pickText = (text: unknown, userLocale: string, defaultLanguage: string | null): string | null => {
  if (!isRecord(text)) return null;
  const base = userLocale.split("-")[0];
  const sameBase = Object.keys(text).filter((code) => code !== userLocale && code.split("-")[0] === base);
  const locales = [userLocale, ...sameBase, ...(defaultLanguage ? [defaultLanguage] : [])];
  for (const locale of locales) {
    const value = text[locale];
    if (typeof value !== "string") continue;
    const plain = getTextContent(value);
    if (plain) return plain;
  }
  return null;
};

/**
 * What a refused field's path (`file.survey.blocks.1.elements.0.choices.2.label.en-US`, from the root of
 * the uploaded file or of the request body) points at in `survey`: the file's survey, or the reviewed draft
 * an Update would send. `null` when the path leads to no question of it — an ending, a setting, a sheet row
 * an Excel export's refusal was renamed to — or when there is no survey to look in.
 */
export const getFieldProblemTarget = (
  name: string,
  survey: unknown,
  userLocale: string
): TFieldProblemTarget | null => {
  if (!isRecord(survey) || !Array.isArray(survey.blocks)) return null;
  const segments = name
    .replace(/^file\./, "")
    .replace(/^survey\./, "")
    .split(".");
  const [blocksWord, blockSegment, elementsWord, elementSegment, listWord, optionSegment] = segments;
  if (blocksWord !== "blocks" || elementsWord !== "elements") return null;

  const blockIndex = toIndex(blockSegment);
  const elementIndex = toIndex(elementSegment);
  const block = at(survey.blocks, blockIndex);
  const element = isRecord(block) ? at(block.elements, elementIndex) : undefined;
  if (blockIndex === null || elementIndex === null || !isRecord(element)) return null;

  // Questions are numbered across the survey, as the editor lists them, not within their block.
  const before = survey.blocks
    .slice(0, blockIndex)
    .reduce<number>(
      (count, earlier) =>
        count + (isRecord(earlier) && Array.isArray(earlier.elements) ? earlier.elements.length : 0),
      0
    );
  const defaultLanguage = typeof survey.defaultLanguage === "string" ? survey.defaultLanguage : null;
  const question = {
    text: pickText(element.headline, userLocale, defaultLanguage),
    position: before + elementIndex + 1,
  };

  const optionIndex = listWord === "choices" ? toIndex(optionSegment) : null;
  const choice = at(element.choices, optionIndex);
  const option =
    optionIndex !== null && isRecord(choice)
      ? { text: pickText(choice.label, userLocale, defaultLanguage), position: optionIndex + 1 }
      : null;

  return { question, option };
};

/**
 * The survey of an uploaded Formbricks file, read again in the browser after the server refused it, so
 * the dialog can name the refused questions. `null` for a file that is not a JSON object with a survey (an
 * Excel export, a Qualtrics export, a broken edit) or that is past the import's size cap.
 */
export const readSurveyOfFile = async (file: Blob): Promise<unknown> => {
  if (file.size > SURVEY_IMPORT_MAX_FILE_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(await file.text());
    return isRecord(parsed) && isRecord(parsed.survey) ? parsed.survey : null;
  } catch (error) {
    // Not JSON, or the browser could not read the file again: the dialog then names no question.
    if (error instanceof SyntaxError || error instanceof DOMException) return null;
    throw error;
  }
};

type TTranslate = (key: string, options?: Record<string, unknown>) => string;

/** The row an Excel export's refusal is renamed to (`R5`, `R5 (en-US)`): see `nameRefusalsBySheetRow`. */
const SHEET_ROW_NAME = /^R(\d+)(?: \(([^()]+)\))?$/;

/** One part of the target: by its text when it has one, else by its position. */
const describePart = (
  part: TFieldProblemTarget["question"],
  kind: "question" | "option",
  t: TTranslate
): string => {
  if (kind === "option") {
    return part.text
      ? t("workspace.surveys.import.errors.field_problems.option_named", { text: part.text })
      : t("workspace.surveys.import.errors.field_problems.option_numbered", { position: part.position });
  }
  return part.text
    ? t("workspace.surveys.import.errors.field_problems.question_named", { text: part.text })
    : t("workspace.surveys.import.errors.field_problems.question_numbered", { position: part.position });
};

/**
 * Where a refused field is, as the dialog shows it in the user's language: "Question “Pick a plan” ›
 * Option 2", by text where the survey has one, else by position; for an Excel export's refusal, the sheet
 * row it was renamed to ("Row 5 (en-US)"). `null` when the name leads nowhere a user would recognise (see
 * {@link getFieldProblemTarget}), so the dialog shows only what is wrong.
 */
export const describeFieldProblemTarget = (
  name: string,
  survey: unknown,
  userLocale: string,
  t: TTranslate
): string | null => {
  const row = SHEET_ROW_NAME.exec(name);
  if (row) {
    const [, number, language] = row;
    const label = t("common.row_n", { n: Number(number) });
    return language ? `${label} (${language})` : label;
  }
  const target = getFieldProblemTarget(name, survey, userLocale);
  if (!target) return null;
  const parts = [describePart(target.question, "question", t)];
  if (target.option) parts.push(describePart(target.option, "option", t));
  return parts.join(" › ");
};
