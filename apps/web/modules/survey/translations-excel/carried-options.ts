import type { TSurvey } from "@formbricks/types/surveys/types";
import { getCarriedOptionIds, getCarryForwardSource } from "@/modules/survey/editor/lib/carry-forward";
import type { TSurveyText } from "@/modules/survey/lib/survey-texts";

/**
 * Options a question carries forward from an earlier one (ENG-7427) are read-only copies of the source's:
 * the editor keeps them in sync, so their text is changed on the source. The workbook leaves them out, the
 * preview skips them, and Apply syncs the copies as the editor does after every change.
 */
export type TCarriedOptions = {
  /** Whether a text is a carried copy of an earlier question's option. */
  isCarriedOption: (text: TSurveyText) => boolean;
  /**
   * The same field on every copy of a source option, through chains (C carries from B, which carries from
   * A): the question holding the copy and its index path, where Apply's sync writes a change to the option.
   */
  copiesOf: (text: TSurveyText) => TCarriedCopy[];
};

export type TCarriedCopy = { elementId: string; path: string };

type TCopy = { elementId: string; path: (choiceIndex: number, property: string) => string };

export const createCarriedOptions = (survey: TSurvey): TCarriedOptions => {
  const carriedByElement = new Map<string, ReadonlySet<string>>();
  // Who carries from whom: source id → the questions carrying its options, with where their choices sit.
  const copiesBySource = new Map<string, (TCopy & { choiceIds: string[] })[]>();
  survey.blocks.forEach((block, blockIndex) =>
    block.elements.forEach((element, elementIndex) => {
      const carried = getCarriedOptionIds(survey, element);
      carriedByElement.set(element.id, carried);
      const source = carried.size > 0 ? getCarryForwardSource(survey, element) : null;
      if (!source || !("choices" in element)) return;
      const copies = copiesBySource.get(source.id) ?? [];
      copies.push({
        elementId: element.id,
        choiceIds: element.choices.map(({ id }) => id),
        path: (choiceIndex, property) =>
          `blocks.${blockIndex}.elements.${elementIndex}.choices.${choiceIndex}.${property}`,
      });
      copiesBySource.set(source.id, copies);
    })
  );

  const isCarried = (elementId: string, choiceId: string) =>
    carriedByElement.get(elementId)?.has(choiceId) ?? false;

  const copiesOfOption = (elementId: string, choiceId: string, property: string): TCarriedCopy[] =>
    (copiesBySource.get(elementId) ?? []).flatMap((copy) => {
      if (!isCarried(copy.elementId, choiceId)) return [];
      const path = copy.path(copy.choiceIds.indexOf(choiceId), property);
      return [{ elementId: copy.elementId, path }, ...copiesOfOption(copy.elementId, choiceId, property)];
    });

  return {
    isCarriedOption: (text) =>
      text.owner.kind === "element" &&
      text.field.kind === "choice" &&
      isCarried(text.owner.element.id, text.field.choiceId),
    copiesOf: (text) =>
      text.owner.kind === "element" && text.field.kind === "choice"
        ? copiesOfOption(text.owner.element.id, text.field.choiceId, text.field.property)
        : [],
  };
};
