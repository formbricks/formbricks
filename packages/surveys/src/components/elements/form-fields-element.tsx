import { useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { FormField, type FormFieldConfig } from "@formbricks/survey-ui";
import { type TResponseData, type TResponseTtc } from "@formbricks/types/responses";
import type { TSurveyFormField, TSurveyFormFieldsElement } from "@formbricks/types/surveys/elements";
import { getLocalizedValue } from "@/lib/i18n";
import { getUpdatedTtc, useTtc } from "@/lib/ttc";

interface FormFieldsElementProps {
  element: TSurveyFormFieldsElement;
  /** The answers by field id; a field left empty has no entry. */
  value: Record<string, string>;
  onChange: (responseData: TResponseData) => void;
  languageCode: string;
  ttc: TResponseTtc;
  setTtc: (ttc: TResponseTtc) => void;
  currentElementId: string;
  dir?: "ltr" | "rtl" | "auto";
  /** The error of each field, by field id. */
  fieldErrorMessages?: Record<string, string>;
}

const getInputType = (inputType: TSurveyFormField["inputType"]): FormFieldConfig["type"] =>
  inputType === "phone" ? "tel" : inputType;

export function FormFieldsElement({
  element,
  value,
  onChange,
  languageCode,
  ttc,
  setTtc,
  currentElementId,
  dir = "auto",
  fieldErrorMessages = {},
}: Readonly<FormFieldsElementProps>) {
  const [startTime, setStartTime] = useState(() => performance.now());
  const isCurrent = element.id === currentElementId;
  const { t } = useTranslation();

  useTtc(element.id, ttc, setTtc, startTime, setStartTime, isCurrent);

  const handleChange = (answers: Record<string, string>) => {
    onChange({
      [element.id]: Object.fromEntries(Object.entries(answers).filter(([, answer]) => answer.trim() !== "")),
    });
  };

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    setTtc(getUpdatedTtc(ttc, element.id, performance.now() - startTime));
  };

  const fields = element.fields.map<FormFieldConfig>((field) => ({
    id: field.id,
    label: getLocalizedValue(field.label, languageCode),
    placeholder: getLocalizedValue(field.placeholder, languageCode),
    required: field.required,
    type: getInputType(field.inputType),
    longAnswer: field.inputType === "text" && field.longAnswer === true,
    errorMessage: Object.hasOwn(fieldErrorMessages, field.id) ? fieldErrorMessages[field.id] : undefined,
  }));

  return (
    <form key={element.id} onSubmit={handleSubmit} className="w-full">
      <FormField
        elementId={element.id}
        headline={getLocalizedValue(element.headline, languageCode)}
        description={element.subheader ? getLocalizedValue(element.subheader, languageCode) : undefined}
        fields={fields}
        value={value}
        onChange={handleChange}
        required={element.required}
        requiredLabel={t("common.required")}
        dir={dir}
        imageUrl={element.imageUrl}
        imageAltText={getLocalizedValue(element.imageAltText, languageCode)}
        videoUrl={element.videoUrl}
      />
    </form>
  );
}
