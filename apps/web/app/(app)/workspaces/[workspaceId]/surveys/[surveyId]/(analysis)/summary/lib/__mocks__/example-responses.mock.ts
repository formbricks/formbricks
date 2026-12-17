import { type TSurvey } from "@formbricks/types/surveys/types";
import { EXAMPLE_RESPONSE_COUNT, buildExampleResponsesSchema } from "../example-responses";

export const i18n = (s: string) => ({ default: s });

export const baseQuestion = {
  required: true,
  headline: i18n("hi"),
  subheader: undefined,
};

export const makeSurvey = (questions: TSurvey["questions"]): TSurvey =>
  ({
    id: "survey_1",
    name: "Demo Survey",
    welcomeCard: { enabled: false, headline: i18n("Welcome") },
    endings: [{ id: "ending_1" }],
    blocks: [{ id: "block_1", name: "Block 1", elements: questions }],
    questions: [],
  }) as unknown as TSurvey;

export const makeLegacySurvey = (questions: TSurvey["questions"]): TSurvey =>
  ({
    id: "survey_1",
    name: "Demo Survey",
    welcomeCard: { enabled: false, headline: i18n("Welcome") },
    blocks: [],
    questions,
  }) as unknown as TSurvey;

// An LLM result that answers every open-text element of every planned row.
export const openTextAnswersResult = (survey: TSurvey) => {
  const { ctx } = buildExampleResponsesSchema(survey);
  return {
    object: {
      responses: Array.from({ length: EXAMPLE_RESPONSE_COUNT }, (_, index) => ({
        rowId: `row_${index}`,
        answers: ctx.openTextElementIds.map((id) => ({
          elementId: id,
          answer: `Open text answer ${index}`,
        })),
      })),
    },
  };
};

export const getOpenTextRowsFromPrompt = (
  prompt: string
): Array<{
  rowId: string;
  requestedOpenTextAnswers: Array<{ elementId: string }>;
}> => {
  const marker = "Survey context (JSON):\n";
  const contextStart = prompt.indexOf(marker);
  if (contextStart === -1) throw new Error("Expected survey context in prompt");

  const context = JSON.parse(prompt.slice(contextStart + marker.length)) as {
    rows: ReturnType<typeof getOpenTextRowsFromPrompt>;
  };
  return context.rows;
};
