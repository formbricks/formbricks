import {
  blocksElement,
  flowBlock,
  flowElement,
  flowEmbedded,
  flowEnd,
  optionsElement,
  question,
  resetFlowIds,
  survey,
} from "./qsf-builders";

/**
 * Synthetic exports for question and answer codes (ENG-8078, ADR 0106). No customer file: the layout is
 * the one the issue describes, export tags `Q1`, `Q1a` … `Q1f`, `Q2` … `Q8`.
 */

export const TAGGED_EXPORT_TAGS = [
  "Q1",
  "Q1a",
  "Q1b",
  "Q1c",
  "Q1d",
  "Q1e",
  "Q1f",
  "Q2",
  "Q3",
  "Q4",
  "Q5",
  "Q6",
  "Q7",
  "Q8",
] as const;

type TQuestion = ReturnType<typeof question>;

/** A one-block survey of `questions`, with `embeddedData` set in the flow before it. */
const oneBlockSurvey = (name: string, questions: TQuestion[], embeddedData: string[] = []) => {
  resetFlowIds();
  const ids = questions.map((entry) => entry.PrimaryAttribute);
  return survey(
    name,
    "EN",
    [
      ...questions,
      blocksElement([{ id: "BL_1", description: "Questions", type: "Default", elements: ids }]),
      flowElement([
        ...(embeddedData.length > 0 ? [flowEmbedded(embeddedData)] : []),
        flowBlock("BL_1"),
        flowEnd(),
      ]),
      optionsElement(),
    ],
    questions.length
  );
};

/** One open question per tag, in that order, `QID1`, `QID2`, …. */
export function buildTaggedQsf(
  tags: readonly string[] = TAGGED_EXPORT_TAGS,
  embeddedData: string[] = []
): Record<string, unknown> {
  const questions = tags.map((tag, index) =>
    question({ qid: `QID${index + 1}`, tag, text: `Question ${tag}`, type: "TE", selector: "SL" })
  );
  return oneBlockSurvey("Tagged questions", questions, embeddedData);
}

type TOptionSpec = { id: string; display: string; recode?: string; textEntry?: boolean };

/**
 * `question()` with the options under the ids Qualtrics gave them (gaps where options were deleted) and
 * their `RecodeValues`, on `Choices`, or on `Answers` (a matrix's scale points).
 */
const withOptions = (base: TQuestion, list: "Choices" | "Answers", options: TOptionSpec[]): TQuestion => {
  const order = list === "Choices" ? "ChoiceOrder" : "AnswerOrder";
  const recodes = options.filter((option) => option.recode !== undefined);
  return {
    ...base,
    Payload: {
      ...base.Payload,
      [list]: Object.fromEntries(
        options.map((option) => [
          option.id,
          { Display: option.display, ...(option.textEntry ? { TextEntry: "true" } : {}) },
        ])
      ),
      [order]: options.map((option) => option.id),
      ...(recodes.length > 0
        ? { RecodeValues: Object.fromEntries(recodes.map((option) => [option.id, option.recode])) }
        : {}),
    },
  };
};

/**
 * `RecodeValues` of each kind the import reads, and one it ignores:
 *
 * - `QID1` single choice, ids 1, 2, 4, 5 and an Other (6), recoded 1, 2, 4, -99 and 99;
 * - `QID2` multi choice whose recodes repeat a value (`7` twice) and use letters (`A`);
 * - `QID3` ranking, recoded 10, 20, 30;
 * - `QID4` matrix, its scale points recoded 5 … 1 and its statements left alone;
 * - `QID5` NPS with recodes, which a scale has no answer codes for.
 */
export function buildRecodedQsf(): Record<string, unknown> {
  const single = withOptions(
    question({ qid: "QID1", tag: "Q1", text: "How did you hear about us?", type: "MC", selector: "SAVR" }),
    "Choices",
    [
      { id: "1", display: "Search", recode: "1" },
      { id: "2", display: "Friend", recode: "2" },
      { id: "4", display: "Ad", recode: "4" },
      { id: "5", display: "Don't know", recode: "-99" },
      { id: "6", display: "Other", recode: "99", textEntry: true },
    ]
  );
  const multi = withOptions(
    question({ qid: "QID2", tag: "Q2", text: "Which do you use?", type: "MC", selector: "MAVR" }),
    "Choices",
    [
      { id: "1", display: "Email", recode: "A" },
      { id: "2", display: "SMS", recode: "7" },
      { id: "3", display: "Push", recode: "7" },
    ]
  );
  const ranking = withOptions(
    question({ qid: "QID3", tag: "Q3", text: "Rank these", type: "RO", selector: "DND" }),
    "Choices",
    [
      { id: "1", display: "Price", recode: "10" },
      { id: "2", display: "Speed", recode: "20" },
      { id: "3", display: "Support", recode: "30" },
    ]
  );
  const matrix = withOptions(
    question({
      qid: "QID4",
      tag: "Q4",
      text: "Rate these",
      type: "Matrix",
      selector: "Likert",
      subSelector: "SingleAnswer",
      choices: [{ display: "Staff" }, { display: "Shop" }],
    }),
    "Answers",
    [
      { id: "1", display: "Good", recode: "5" },
      { id: "2", display: "Fair", recode: "3" },
      { id: "3", display: "Poor", recode: "1" },
    ]
  );
  const nps = withOptions(
    question({
      qid: "QID5",
      tag: "Q5",
      text: "How likely are you to recommend us?",
      type: "MC",
      selector: "NPS",
    }),
    "Choices",
    Array.from({ length: 11 }, (_, index) => ({
      id: String(index + 1),
      display: String(index),
      recode: String(index),
    }))
  );
  return oneBlockSurvey("Recoded questions", [single, multi, ranking, matrix, nps]);
}
