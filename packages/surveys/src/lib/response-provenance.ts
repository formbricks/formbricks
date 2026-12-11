import { useRef } from "preact/hooks";
import { getResponseChoiceIds, mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseChoiceIds, TResponseData } from "@formbricks/types/responses";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { TPageVisibility } from "./block-flow";
import { dropOptionsFromAnswer } from "./option-answers";

type TCapturedAnswers = Map<string, { answer: string; ids: (string | null)[] }>;

const captureAnswers = (
  captured: TCapturedAnswers,
  answers: TResponseData,
  incoming?: TResponseChoiceIds
) => {
  const valid = mergeResponseChoiceIds(undefined, answers, incoming, answers);
  for (const [id, answer] of Object.entries(answers)) {
    const ids = Object.getOwnPropertyDescriptor(valid, id)?.value as (string | null)[] | undefined;
    const serialized = JSON.stringify(answer);
    if (ids && serialized !== undefined) captured.set(id, { answer: serialized, ids: [...ids] });
    else captured.delete(id);
  }
};

const initialCapturedAnswers = (answers: TResponseData, ids?: TResponseChoiceIds): TCapturedAnswers => {
  const captured: TCapturedAnswers = new Map();
  captureAnswers(captured, answers, ids);
  return captured;
};

/** Keep collected identity bound to the exact answer, before logic, prefills or hidden data alter it. */
export const useResponseProvenance = (
  initialAnswers: TResponseData = {},
  initialIds?: TResponseChoiceIds
) => {
  const capturedRef = useRef<TCapturedAnswers | null>(null);
  capturedRef.current ??= initialCapturedAnswers(initialAnswers, initialIds);
  const captured = capturedRef.current;

  const capture = (answers: TResponseData, incoming?: TResponseChoiceIds) =>
    captureAnswers(captured, answers, incoming);

  const forAnswers = (answers: TResponseData): TResponseChoiceIds =>
    Object.fromEntries(
      Object.entries(answers).flatMap(([id, answer]) => {
        const entry = captured.get(id);
        return entry && entry.answer === JSON.stringify(answer) ? [[id, entry.ids]] : [];
      })
    );

  const discard = (ids: string[]) => {
    for (const id of ids) captured.delete(id);
  };

  const restore = (answers: TResponseData, incoming?: TResponseChoiceIds) => {
    captured.clear();
    capture(answers, incoming);
  };

  return { capture, forAnswers, discard, restore };
};

/** Project captured slots through the same option filter that produced the displayed answer. */
export const getPageChoiceIds = (
  answers: TResponseData,
  page: TPageVisibility,
  blocks: TSurveyBlock[],
  language: string,
  captured: TResponseChoiceIds
): TResponseChoiceIds => {
  const elements = new Map(blocks.flatMap((block) => block.elements.map((element) => [element.id, element])));
  return Object.fromEntries(
    Object.entries(captured).flatMap(([elementId, ids]) => {
      if (page.hiddenElementIds.includes(elementId)) return [];
      const original = answers[elementId];
      const element = elements.get(elementId);
      const hidden = page.optionsNotShown[elementId];
      if (
        typeof original === "string" &&
        element &&
        hidden &&
        original !== "" &&
        dropOptionsFromAnswer(element, hidden, original, language) === ""
      )
        return [];
      const kept =
        Array.isArray(original) && element && hidden
          ? ids.filter((_, index) => {
              const filtered = dropOptionsFromAnswer(element, hidden, [original[index]], language);
              return Array.isArray(filtered) && filtered.length === 1;
            })
          : ids;
      const shown = page.data[elementId];
      // Piped Other text may change a label but retains its position. Any incompatible shape loses identity.
      return shown !== undefined && getResponseChoiceIds({ [elementId]: kept }, elementId, shown)
        ? [[elementId, kept]]
        : [];
    })
  );
};
