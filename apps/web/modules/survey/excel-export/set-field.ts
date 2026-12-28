import { createId } from "@paralleldrive/cuid2";
import type { TI18nString } from "@formbricks/types/i18n";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { MAX_FORM_FIELDS } from "@formbricks/types/surveys/form-fields";
import type { TSurveyImportSheetRowSkipCause } from "@/modules/survey/import/types";
import { createFormField } from "@/modules/survey/lib/element-presets";
import { CHOICE_TYPES, PROPERTY_TYPES, type TExcelExportField } from "./labels";

type TSetFieldResult = { refusal: TSurveyImportSheetRowSkipCause } | { undo: () => void };

const addFormField = (element: TSurveyElement, label: TI18nString): TSetFieldResult => {
  if (element.type !== TSurveyElementTypeEnum.FormFields) return { refusal: "field_not_in_question" };
  const { fields } = element;
  // Refused row by row: a question the sheet creates would otherwise be dropped with its valid fields.
  if (fields.length >= MAX_FORM_FIELDS) return { refusal: "invalid_question" };
  fields.push({ ...createFormField(Object.keys(label)), label });
  return { undo: () => fields.pop() };
};

/**
 * Add `text` to `element` as `field`: why it can't be, or how to take it back out. `isCreated` says the
 * sheet created the question, whose fields are all its rows' to set.
 */
export const setField = (
  element: TSurveyElement & Record<string, unknown>,
  field: TExcelExportField,
  text: TI18nString,
  isCreated: boolean
): TSetFieldResult => {
  switch (field.kind) {
    case "choice": {
      if (!CHOICE_TYPES.has(element.type)) return { refusal: "field_not_in_question" };
      const choices = element.choices as { id: string; label: TI18nString }[];
      // "Other" stays last, as the editor keeps it.
      const otherIndex = choices.findIndex((choice) => choice.id === "other");
      const at = otherIndex < 0 ? choices.length : otherIndex;
      choices.splice(at, 0, { id: createId(), label: text });
      return { undo: () => choices.splice(at, 1) };
    }
    case "matrixRow":
    case "matrixColumn": {
      if (element.type !== TSurveyElementTypeEnum.Matrix) return { refusal: "field_not_in_question" };
      const list = element[field.kind === "matrixRow" ? "rows" : "columns"] as {
        id: string;
        label: TI18nString;
      }[];
      list.push({ id: createId(), label: text });
      return { undo: () => list.pop() };
    }
    case "formField":
      return addFormField(element, text);
    case "property": {
      const types = PROPERTY_TYPES[field.property];
      if (types !== "all" && !types.has(element.type)) return { refusal: "field_not_in_question" };
      // A field an existing question has is a keyed row: a second one is nothing to add.
      if (!isCreated && element[field.property] !== undefined) {
        return { refusal: "field_taken" };
      }
      element[field.property] = text;
      return { undo: () => delete element[field.property] };
    }
  }
  throw new Error("Unhandled Excel export field", { cause: field satisfies never });
};
