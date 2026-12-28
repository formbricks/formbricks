import { validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { collectDeclaredFieldNames } from "@formbricks/types/surveys/declared-field-guard";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { withFilledCodes } from "@/modules/survey/editor/lib/blocks";
import { resetElementCodes } from "@/modules/survey/editor/lib/element-codes";

/**
 * Finish the sheet's working copy once invalid questions are gone and every option is in place.
 * Only then do we know all the export column names, including those derived from answer codes.
 * Check existing questions first so any clash is reported on the addition, wherever it was inserted.
 */
export const fillSheetCodes = (survey: TSurvey, created: ReadonlySet<string>): TSurvey => {
  const filled = withFilledCodes(survey);
  if (!created.size) return filled;

  const elements = filled.blocks.flatMap((block) => block.elements);
  const existing = elements.filter((element) => !created.has(element.id));
  const added = elements.filter((element) => created.has(element.id));
  const issues = validateSurveyCodes({
    blocks: [{ elements: existing }, { elements: added }],
    embeddedDataNames: collectDeclaredFieldNames(filled),
  });

  let reset = false;
  for (const { path } of issues) {
    const [, blockIndex, , elementIndex] = path;
    if (blockIndex !== 1) continue;
    const element = added[Number(elementIndex)];
    Object.assign(element, resetElementCodes(element));
    reset = true;
  }
  return reset ? withFilledCodes(filled) : filled;
};
