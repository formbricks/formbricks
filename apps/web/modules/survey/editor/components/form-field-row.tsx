"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVerticalIcon, LockIcon, TrashIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyFormField } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TUserLocale } from "@formbricks/types/user";
import { ElementFormInput } from "@/modules/survey/components/element-form-input";
import { ValidationRuleInputTypeSelector } from "@/modules/survey/editor/components/validation-rule-input-type-selector";
import { getInputTypeChange } from "@/modules/survey/editor/lib/form-fields-editing";
import { getFormFieldName } from "@/modules/survey/lib/form-field-name";
import { Button } from "@/modules/ui/components/button";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface FormFieldRowProps {
  readonly field: TSurveyFormField;
  readonly fieldIdx: number;
  readonly elementIdx: number;
  readonly localSurvey: TSurvey;
  readonly isInvalid: boolean;
  readonly locale: TUserLocale;
  readonly isStorageConfigured: boolean;
  /** The last field left cannot go: a form asks for at least one. */
  readonly isDeletable: boolean;
  readonly onUpdate: (attributes: Partial<TSurveyFormField>) => void;
  readonly onDelete: () => void;
}

/** One form field of a Form fields question: drag handle, label, placeholder, input type, required, delete. */
export const FormFieldRow = ({
  field,
  fieldIdx,
  elementIdx,
  localSurvey,
  isInvalid,
  locale,
  isStorageConfigured,
  isDeletable,
  onUpdate,
  onDelete,
}: FormFieldRowProps) => {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: field.id });
  const name = getFormFieldName(field, fieldIdx, t);

  const renderTextInput = (property: "label" | "placeholder", placeholder: string, ariaLabel: string) => {
    const inputId = `field-${fieldIdx}-${property}`;
    return (
      <ElementFormInput
        key={`${field.id}-${property}`}
        id={inputId}
        placeholder={placeholder}
        label=""
        ariaLabel={ariaLabel}
        localSurvey={localSurvey}
        elementIdx={elementIdx}
        value={field[property]}
        // The input writes under its own id; the text belongs to this field.
        updateElement={(_, data) => onUpdate({ [property]: (data as Record<string, TI18nString>)[inputId] })}
        isInvalid={isInvalid}
        className="mt-0"
        isErrorBelow
        locale={locale}
        isStorageConfigured={isStorageConfigured}
      />
    );
  };

  return (
    <div
      className="flex w-full items-start gap-2"
      ref={setNodeRef}
      style={{
        transition: transition ?? "transform 100ms ease",
        transform: CSS.Translate.toString(transform),
      }}>
      <div
        {...listeners}
        {...attributes}
        className="flex h-10 items-center"
        aria-label={t("workspace.surveys.edit.reorder_field", { field: name })}>
        <GripVerticalIcon className="size-4 cursor-move text-slate-400" />
      </div>

      <div className="flex w-full gap-x-2">
        {renderTextInput(
          "label",
          t("common.form_field_n", { n: fieldIdx + 1 }),
          t("workspace.surveys.edit.field_label", { field: name })
        )}
        {renderTextInput(
          "placeholder",
          t("common.placeholder"),
          t("workspace.surveys.edit.field_placeholder", { field: name })
        )}
      </div>

      <div className="flex h-10 w-28 shrink-0 items-center">
        <ValidationRuleInputTypeSelector
          value={field.inputType}
          ariaLabel={t("workspace.surveys.edit.field_input_type", { field: name })}
          onChange={(inputType) => onUpdate(getInputTypeChange(field, inputType))}
        />
      </div>

      <div className="flex h-10 w-16 shrink-0 items-center">
        <Switch
          checked={field.required}
          aria-label={t("workspace.surveys.edit.field_required", { field: name })}
          onCheckedChange={(required) => onUpdate({ required })}
        />
      </div>

      <TooltipRenderer
        triggerClass="flex h-10 items-center"
        tooltipContent={
          isDeletable ? t("workspace.surveys.edit.delete_field") : t("workspace.surveys.edit.min_form_fields")
        }>
        <Button
          type="button"
          variant="secondary"
          size="icon"
          aria-label={t("workspace.surveys.edit.delete_field")}
          disabled={!isDeletable}
          onClick={onDelete}>
          {isDeletable ? <TrashIcon /> : <LockIcon />}
        </Button>
      </TooltipRenderer>
    </div>
  );
};
