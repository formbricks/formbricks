import { createId } from "@paralleldrive/cuid2";
import type { TFunction } from "i18next";
import { TSurveyElementTypeEnum, type TSurveyFormField } from "@formbricks/types/surveys/elements";
import { DEFAULT_FORM_FIELD_COUNT } from "@formbricks/types/surveys/form-fields";
import type { TWorkspace } from "@formbricks/types/workspace";
import { createI18nString } from "@/lib/i18n/utils";
import { replaceElementPresetPlaceholders } from "@/lib/utils/templates";

/** A form field as the editor adds one: no label yet, one line of text, optional. */
export const createFormField = (languageCodes: string[]): TSurveyFormField => ({
  id: createId(),
  label: createI18nString("", languageCodes),
  placeholder: createI18nString("", languageCodes),
  required: false,
  inputType: "text",
});

/**
 * What the editor gives a new element of each type: its texts and settings before anyone edits them.
 * Free of JSX and icons, so server code that adds elements (an Excel export imported into its survey,
 * ENG-6809) builds them exactly as the editor's picker does; `getElementTypes` in `elements.tsx` takes
 * its presets from here.
 */
export const getElementPreset = (type: TSurveyElementTypeEnum, t: TFunction): Record<string, unknown> => {
  switch (type) {
    case TSurveyElementTypeEnum.OpenText:
      return {
        headline: createI18nString("", []),
        placeholder: createI18nString(t("templates.free_text_placeholder"), []),
        longAnswer: true,
        inputType: "text",
      };
    case TSurveyElementTypeEnum.FormFields:
      return {
        headline: createI18nString("", []),
        fields: Array.from({ length: DEFAULT_FORM_FIELD_COUNT }, () => createFormField([])),
      };
    case TSurveyElementTypeEnum.MultipleChoiceSingle:
      return {
        headline: createI18nString("", []),
        choices: [
          {
            id: createId(),
            label: createI18nString("", []),
          },
          {
            id: createId(),
            label: createI18nString("", []),
          },
        ],
        shuffleOption: "none",
      };
    case TSurveyElementTypeEnum.MultipleChoiceMulti:
      return {
        headline: createI18nString("", []),
        choices: [
          {
            id: createId(),
            label: createI18nString("", []),
          },
          {
            id: createId(),
            label: createI18nString("", []),
          },
          {
            id: createId(),
            label: createI18nString("", []),
          },
        ],
        shuffleOption: "none",
      };
    case TSurveyElementTypeEnum.PictureSelection:
      return {
        headline: createI18nString("", []),
        allowMulti: true,
        choices: [],
      };
    case TSurveyElementTypeEnum.Rating:
      return {
        headline: createI18nString("", []),
        scale: "star",
        range: 5,
        lowerLabel: createI18nString(t("templates.rating_lower_label"), []),
        upperLabel: createI18nString(t("templates.rating_upper_label"), []),
      };
    case TSurveyElementTypeEnum.NPS:
      return {
        headline: createI18nString("", []),
        lowerLabel: createI18nString(t("templates.nps_lower_label"), []),
        upperLabel: createI18nString(t("templates.nps_upper_label"), []),
      };
    case TSurveyElementTypeEnum.CSAT:
      return {
        headline: createI18nString("", []),
        scale: "smiley",
        range: 5,
        lowerLabel: createI18nString(t("templates.csat_lower_label"), []),
        upperLabel: createI18nString(t("templates.csat_upper_label"), []),
      };
    case TSurveyElementTypeEnum.CES:
      return {
        headline: createI18nString("", []),
        scale: "number",
        range: 5,
        lowerLabel: createI18nString(t("templates.ces_lower_label"), []),
        upperLabel: createI18nString(t("templates.ces_upper_label"), []),
      };
    case TSurveyElementTypeEnum.Ranking:
      return {
        headline: createI18nString("", []),
        choices: [
          {
            id: createId(),
            label: createI18nString("", []),
          },
          {
            id: createId(),
            label: createI18nString("", []),
          },
        ],
      };
    case TSurveyElementTypeEnum.Matrix:
      return {
        headline: createI18nString("", []),
        rows: [
          { id: createId(), label: createI18nString("", []) },
          { id: createId(), label: createI18nString("", []) },
        ],
        columns: [
          { id: createId(), label: createI18nString("", []) },
          { id: createId(), label: createI18nString("", []) },
        ],
        shuffleOption: "none",
      };
    case TSurveyElementTypeEnum.CTA:
      return {
        headline: createI18nString("", []),
        ctaButtonLabel: createI18nString(t("templates.book_interview"), []),
        buttonUrl: "",
        buttonExternal: true,
        required: false,
      };
    case TSurveyElementTypeEnum.Consent:
      return {
        headline: createI18nString("", []),
        label: createI18nString("", []),
      };
    case TSurveyElementTypeEnum.FileUpload:
      return {
        headline: createI18nString("", []),
        allowMultipleFiles: false,
      };
    case TSurveyElementTypeEnum.Signature:
      return {
        headline: createI18nString("", []),
        required: true,
        allowTypedSignature: true,
      };
    case TSurveyElementTypeEnum.Date:
      return {
        headline: createI18nString("", []),
        format: "M-d-y",
      };
    case TSurveyElementTypeEnum.Cal:
      return {
        headline: createI18nString("", []),
        calUserName: "rick/get-rick-rolled",
      };
    case TSurveyElementTypeEnum.Address:
      return {
        headline: createI18nString("", []),
        addressLine1: { show: true, required: true, placeholder: { default: "Address Line 1" } },
        addressLine2: { show: true, required: true, placeholder: { default: "Address Line 2" } },
        city: { show: true, required: true, placeholder: { default: "City" } },
        state: { show: true, required: true, placeholder: { default: "State" } },
        zip: { show: true, required: true, placeholder: { default: "Zip" } },
        country: { show: true, required: true, placeholder: { default: "Country" } },
      };
    case TSurveyElementTypeEnum.ContactInfo:
      return {
        headline: createI18nString("", []),
        firstName: { show: true, required: true, placeholder: { default: "First Name" } },
        lastName: { show: true, required: true, placeholder: { default: "Last Name" } },
        email: { show: true, required: true, placeholder: { default: "Email" } },
        phone: { show: true, required: true, placeholder: { default: "Phone" } },
        company: { show: true, required: true, placeholder: { default: "Company" } },
      };
  }
  throw new Error("Unhandled element type", { cause: type satisfies never });
};

/**
 * Whether an element of `type` can be required as a whole. A call to action never is, and a form is
 * required through its fields, which all start optional.
 */
export const takesRequiredSwitch = (type: TSurveyElementTypeEnum): boolean =>
  type !== TSurveyElementTypeEnum.CTA && type !== TSurveyElementTypeEnum.FormFields;

export const universalElementPresets = {
  required: false,
};

/** A new element of `type`'s preset, with the workspace's name filled into its placeholders. */
export const getElementDefaults = (
  type: TSurveyElementTypeEnum,
  workspace: Pick<TWorkspace, "name"> | undefined,
  t: TFunction
) => replaceElementPresetPlaceholders(getElementPreset(type, t) as never, workspace);
