import { SurveyImportInputError } from "../../core/errors";
import { readQsf } from "../read-qsf";

export const readError = (qsf: Record<string, unknown>): SurveyImportInputError => {
  try {
    readQsf(qsf);
  } catch (error) {
    if (error instanceof SurveyImportInputError) return error;
    throw error;
  }
  throw new Error("readQsf did not refuse the file");
};

export const minimalQsf = (elements: unknown[], entry: Record<string, unknown> = {}) => ({
  SurveyEntry: { SurveyName: "Minimal", SurveyLanguage: "EN", ...entry },
  SurveyElements: elements,
});

export const sq = (qid: string, payload: Record<string, unknown> = {}) => ({
  Element: "SQ",
  PrimaryAttribute: qid,
  Payload: { QuestionText: `Text of ${qid}`, QuestionType: "TE", Selector: "SL", ...payload },
});

export const bl = (refs: string[]) => ({
  Element: "BL",
  Payload: [
    {
      ID: "BL_1",
      Type: "Default",
      BlockElements: refs.map((ref) => ({ Type: "Question", QuestionID: ref })),
    },
  ],
});

export const fl = (flow: unknown[] = [{ Type: "Block", ID: "BL_1" }]) => ({
  Element: "FL",
  Payload: { Flow: flow },
});
