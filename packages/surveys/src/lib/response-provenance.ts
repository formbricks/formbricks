import { useRef } from "preact/hooks";
import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseChoiceIds, TResponseData } from "@formbricks/types/responses";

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
