import { useRef } from "preact/hooks";
import { mergeResponseChoiceIds } from "@formbricks/types/response-provenance";
import type { TResponseChoiceIds, TResponseData } from "@formbricks/types/responses";

/** Keep collected identity bound to the exact answer, before logic, prefills or hidden data alter it. */
export const useResponseProvenance = () => {
  const captured = useRef(new Map<string, { answer: string; ids: (string | null)[] }>());

  const capture = (answers: TResponseData, incoming?: TResponseChoiceIds) => {
    const valid = mergeResponseChoiceIds(undefined, answers, incoming, answers);
    for (const [id, answer] of Object.entries(answers)) {
      const ids = Object.getOwnPropertyDescriptor(valid, id)?.value as (string | null)[] | undefined;
      const serialized = JSON.stringify(answer);
      if (ids && serialized !== undefined) captured.current.set(id, { answer: serialized, ids: [...ids] });
      else captured.current.delete(id);
    }
  };

  const forAnswers = (answers: TResponseData): TResponseChoiceIds =>
    Object.fromEntries(
      Object.entries(answers).flatMap(([id, answer]) => {
        const entry = captured.current.get(id);
        return entry && entry.answer === JSON.stringify(answer) ? [[id, entry.ids]] : [];
      })
    );

  const discard = (ids: string[]) => {
    for (const id of ids) captured.current.delete(id);
  };

  const restore = (answers: TResponseData, incoming?: TResponseChoiceIds) => {
    captured.current.clear();
    capture(answers, incoming);
  };

  return { capture, forAnswers, discard, restore };
};
