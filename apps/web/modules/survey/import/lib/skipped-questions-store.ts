import { z } from "zod";
import {
  SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS,
  SURVEY_IMPORT_REMEMBERED_SURVEYS,
} from "@/modules/survey/import/limits";
import type { TSurveyImportIssue, TSurveyImportReport } from "@/modules/survey/import/types";

/**
 * The questions an import skipped, kept after the draft opens in the editor (ENG-7429), so they can be
 * added by hand while editing. Per browser, in localStorage, like the editor's other notices: the list is
 * a working aid, and the import report's Download is the copy to keep. Losing it costs nothing.
 *
 * Only what the list shows is kept: each question's label, place and the start of its text, as the
 * report already carries them, and the reason's code. Bounded per survey and in surveys, the oldest
 * dropped first.
 */
export const SKIPPED_QUESTIONS_STORAGE_KEY = "formbricks-survey-import-skipped-questions";

/** Sent to every list on this page when the stored lists change here; other tabs get `storage`. */
const CHANGE_EVENT = "formbricks-survey-import-skipped-questions-change";

// Read back with a schema: storage is the user's own to edit, and an older or newer client may have
// written it. Anything that does not match reads as no list.
const ZPlace = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("row"), row: z.number().int().positive() }),
  z.object({ kind: z.literal("paragraph"), paragraph: z.number().int().positive() }),
  z.object({
    kind: z.literal("table_row"),
    table: z.number().int().positive(),
    row: z.number().int().positive(),
  }),
]);

const ZStoredQuestion = z.object({
  questionTag: z.string().max(200).optional(),
  place: ZPlace.optional(),
  questionText: z.string().max(200).optional(),
  params: z.record(z.string().max(50), z.union([z.string().max(1000), z.number()])).optional(),
});

const ZStoredSurvey = z.object({
  surveyId: z.string().max(100),
  fileName: z.string().max(500),
  savedAt: z.number(),
  /** Every question the import skipped; `questions` holds the first of them. */
  count: z.number().int().nonnegative(),
  questions: z.array(ZStoredQuestion).max(SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS),
});

const ZStore = z.object({ surveys: z.array(ZStoredSurvey).max(SURVEY_IMPORT_REMEMBERED_SURVEYS) });

export type TStoredSkippedQuestions = z.infer<typeof ZStoredSurvey>;

/** The stored lists as text, or `null`: what a component subscribes to, since a string compares by value. */
export const readSkippedQuestionsSnapshot = (): string | null => {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(SKIPPED_QUESTIONS_STORAGE_KEY);
  } catch {
    // Storage refused (Safari's private mode throws): no list.
    return null;
  }
};

const parseStore = (snapshot: string | null): z.infer<typeof ZStore> => {
  if (!snapshot) return { surveys: [] };
  try {
    const parsed = ZStore.safeParse(JSON.parse(snapshot));
    return parsed.success ? parsed.data : { surveys: [] };
  } catch {
    return { surveys: [] };
  }
};

/** A survey's skipped questions in a snapshot, or `null` when the import that made it skipped none. */
export const getStoredSkippedQuestions = (
  snapshot: string | null,
  surveyId: string
): TStoredSkippedQuestions | null =>
  parseStore(snapshot).surveys.find((survey) => survey.surveyId === surveyId) ?? null;

const writeStore = (update: (surveys: TStoredSkippedQuestions[]) => TStoredSkippedQuestions[]): void => {
  if (typeof window === "undefined") return;
  try {
    const surveys = update(parseStore(readSkippedQuestionsSnapshot()).surveys);
    if (surveys.length === 0) window.localStorage.removeItem(SKIPPED_QUESTIONS_STORAGE_KEY);
    else window.localStorage.setItem(SKIPPED_QUESTIONS_STORAGE_KEY, JSON.stringify({ surveys }));
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Storage refused or full: the editor shows no list, and the report's Download still has it.
  }
};

const toStoredQuestion = ({
  questionTag,
  place,
  questionText,
  params,
}: TSurveyImportIssue): z.infer<typeof ZStoredQuestion> => ({
  ...(questionTag === undefined ? {} : { questionTag }),
  ...(place === undefined ? {} : { place }),
  ...(questionText === undefined ? {} : { questionText }),
  ...(params === undefined ? {} : { params }),
});

/**
 * Keep the questions an import skipped for the survey it created or updated. An import that skipped
 * none clears what an earlier one kept for the survey, so its editor shows no list.
 */
export const rememberSkippedQuestions = (surveyId: string, report: TSurveyImportReport): void => {
  const skipped = report.issues.filter((issue) => issue.code === "question_skipped");
  writeStore((surveys) => {
    const others = surveys.filter((survey) => survey.surveyId !== surveyId);
    if (skipped.length === 0) return others;
    const entry: TStoredSkippedQuestions = {
      surveyId,
      fileName: report.source.fileName,
      savedAt: Date.now(),
      count: skipped.length,
      questions: skipped.slice(0, SURVEY_IMPORT_REMEMBERED_SKIPPED_QUESTIONS).map(toStoredQuestion),
    };
    // The newest first; past the cap, the oldest go. A list that does not fit the schema is not kept.
    const next = [entry, ...others].slice(0, SURVEY_IMPORT_REMEMBERED_SURVEYS);
    return ZStore.safeParse({ surveys: next }).success ? next : others;
  });
};

/** Dismiss a survey's list. */
export const forgetSkippedQuestions = (surveyId: string): void => {
  writeStore((surveys) => surveys.filter((survey) => survey.surveyId !== surveyId));
};

/** For `useSyncExternalStore`: changes made on this page, and in other tabs. */
export const subscribeToSkippedQuestions = (onChange: () => void): (() => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SKIPPED_QUESTIONS_STORAGE_KEY) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
};

/** The stored question as a report line, for the report's helpers to name and explain. */
export const toSkippedQuestionIssue = (question: z.infer<typeof ZStoredQuestion>): TSurveyImportIssue => ({
  code: "question_skipped",
  severity: "warning",
  ...question,
});
