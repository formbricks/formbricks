import type { TSurvey } from "@formbricks/types/surveys/types";
import { getCarriedOptionIds } from "@/modules/survey/editor/lib/carry-forward";
import type { TSurveyText } from "@/modules/survey/lib/survey-texts";

/**
 * Options a question carries forward from an earlier one (ENG-7427) are read-only copies of the source's:
 * the editor keeps them in sync, so their text is changed on the source. The workbook leaves them out,
 * and the preview skips them, as the editor does.
 */
export const createCarriedOptionCheck = (survey: TSurvey): ((text: TSurveyText) => boolean) => {
  const carriedByElement = new Map<string, ReadonlySet<string>>();
  return (text) => {
    if (text.owner.kind !== "element" || text.field.kind !== "choice") return false;
    const { element } = text.owner;
    let carried = carriedByElement.get(element.id);
    if (!carried) {
      carried = getCarriedOptionIds(survey, element);
      carriedByElement.set(element.id, carried);
    }
    return carried.has(text.field.choiceId);
  };
};
