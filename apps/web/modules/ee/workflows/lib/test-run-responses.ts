/**
 * The responses a Response completed workflow can be test-run against (ADR 0049): the row the picker
 * shows, how its first answer is summarized, which row is picked by default, and when the picked
 * response is one the trigger would skip. Pure, so the internal list route and the Test popover
 * share it and it is unit-tested without either.
 */
import { getTextContent } from "@formbricks/types/surveys/validation";

/** One row of `GET /api/internal/workflows/{workflowId}/test-responses`. */
export type TWorkflowTestResponse = {
  id: string;
  createdAt: string;
  finished: boolean;
  endingId: string | null;
  /** The first question's answer, as text, cut to `TEST_RESPONSE_FIRST_ANSWER_MAX_LENGTH`. */
  firstAnswer: string | null;
  /** The question that answer belongs to: its headline as plain text, and its type (for its icon). */
  firstAnswerQuestion: string | null;
  firstAnswerQuestionType: string | null;
};

export type TWorkflowTestResponsePage = {
  data: TWorkflowTestResponse[];
  /** `surveyName`: the trigger survey's, shown above the list so it reads as that survey's responses. */
  meta: { nextCursor: string | null; surveyName: string };
};

export const TEST_RESPONSES_PAGE_SIZE = 20;
export const TEST_RESPONSE_FIRST_ANSWER_MAX_LENGTH = 120;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type TTestResponseElement = { id: string; type: string | null; headline: string | null };

/** A headline's text: the default language's (or the first one stored), without markup. */
const toHeadlineText = (headline: unknown): string | null => {
  if (!isRecord(headline)) return null;
  const raw = headline.default ?? Object.values(headline).find((value) => typeof value === "string");
  if (typeof raw !== "string") return null;
  const text = getTextContent(raw).replaceAll(/\s+/g, " ");
  return text === "" ? null : text;
};

/** The survey's questions in survey order, with their type and headline, read off its `blocks` JSON. */
export const getElementsFromBlocks = (blocks: unknown): TTestResponseElement[] => {
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block) => {
    const elements = isRecord(block) && Array.isArray(block.elements) ? block.elements : [];
    return elements.flatMap((element) =>
      isRecord(element) && typeof element.id === "string"
        ? [
            {
              id: element.id,
              type: typeof element.type === "string" ? element.type : null,
              headline: toHeadlineText(element.headline),
            },
          ]
        : []
    );
  });
};

const toAnswerText = (value: unknown): string => {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  // Multiple choice, ranking, contact info and address answers: their text parts, in order.
  let parts: unknown[] = [];
  if (Array.isArray(value)) parts = value;
  else if (isRecord(value)) parts = Object.values(value);
  return parts
    .map((part) => (typeof part === "string" || typeof part === "number" ? String(part).trim() : ""))
    .filter((part) => part !== "")
    .join(", ");
};

const toAnswerLine = (value: unknown): string | null => {
  const text = toAnswerText(value).replaceAll(/\s+/g, " ");
  if (text === "") return null;
  return text.length > TEST_RESPONSE_FIRST_ANSWER_MAX_LENGTH
    ? `${text.slice(0, TEST_RESPONSE_FIRST_ANSWER_MAX_LENGTH - 1)}…`
    : text;
};

/**
 * The first answered question's answer, in survey order, as one line of text, with the question it
 * answers: what tells one response from another in the picker. Questions the survey no longer has are
 * skipped.
 */
export const getFirstAnswer = (
  elements: TTestResponseElement[],
  data: unknown
): { text: string; element: TTestResponseElement } | null => {
  if (!isRecord(data)) return null;
  for (const element of elements) {
    const text = toAnswerLine(data[element.id]);
    if (text !== null) return { text, element };
  }
  return null;
};

/**
 * The response the picker selects: the one picked, while it is still listed, else the newest
 * completed one (what a real run would fire on), else the newest of any.
 */
export const resolveSelectedTestResponseId = (
  responses: Pick<TWorkflowTestResponse, "id" | "finished">[],
  pickedId: string | null
): string | null => {
  if (pickedId && responses.some((response) => response.id === pickedId)) return pickedId;
  return (responses.find((response) => response.finished) ?? responses[0])?.id ?? null;
};

/** Why a real run would not fire on this response; the Test run still runs it. */
export type TTestResponseMismatch = "partial" | "other_ending";

export const getTestResponseMismatch = (
  response: Pick<TWorkflowTestResponse, "finished" | "endingId">,
  endingCardIds: string[]
): TTestResponseMismatch | null => {
  if (!response.finished) return "partial";
  // No endings selected means every ending; a response that reached none still counts then.
  if (endingCardIds.length === 0) return null;
  return response.endingId && endingCardIds.includes(response.endingId) ? null : "other_ending";
};
