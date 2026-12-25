import type { TFunction } from "i18next";
import type { TI18nString } from "@formbricks/types/i18n";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { getLocalizedValue } from "@/lib/i18n/utils";

/** A form field as the editor names it: its label, or "Field 2" while it has none. */
export const getFormFieldName = (field: { label: TI18nString }, fieldIdx: number, t: TFunction): string =>
  getTextContent(getLocalizedValue(field.label, "default")).trim() ||
  t("common.form_field_n", { n: fieldIdx + 1 });
