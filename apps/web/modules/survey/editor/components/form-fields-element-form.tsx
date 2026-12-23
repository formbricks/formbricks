"use client";

import { DndContext } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { LockIcon, PlusIcon } from "lucide-react";
import { type JSX, useEffect, useRef } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TSurveyQuota } from "@formbricks/types/quota";
import type {
  TSurveyElement,
  TSurveyFormField,
  TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import { MAX_FORM_FIELDS } from "@formbricks/types/surveys/form-fields";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TUserLocale } from "@formbricks/types/user";
import { createI18nString, extractLanguageCodes } from "@/lib/i18n/utils";
import { ElementFormInput } from "@/modules/survey/components/element-form-input";
import { FormFieldRow } from "@/modules/survey/editor/components/form-field-row";
import { findFormFieldRemovalBlocker } from "@/modules/survey/editor/lib/embedded-field-removal";
import { describeFieldBlocker } from "@/modules/survey/editor/lib/field-blocker-message";
import {
  moveFormField,
  setFormFields,
  updateFormField,
} from "@/modules/survey/editor/lib/form-fields-editing";
import { createFormField } from "@/modules/survey/lib/element-presets";
import { getFormFieldName } from "@/modules/survey/lib/form-field-name";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface FormFieldsElementFormProps {
  readonly localSurvey: TSurvey;
  readonly element: TSurveyFormFieldsElement;
  readonly elementIdx: number;
  readonly updateElement: (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;
  readonly isInvalid: boolean;
  readonly locale: TUserLocale;
  readonly isStorageConfigured: boolean;
  readonly isExternalUrlsAllowed?: boolean;
  readonly quotas?: TSurveyQuota[];
}

export const FormFieldsElementForm = ({
  element,
  elementIdx,
  updateElement,
  isInvalid,
  localSurvey,
  locale,
  isStorageConfigured,
  isExternalUrlsAllowed,
  quotas = [],
}: FormFieldsElementFormProps): JSX.Element => {
  const { t } = useTranslation();
  const surveyLanguageCodes = extractLanguageCodes(localSurvey.languages);
  const isFull = element.fields.length >= MAX_FORM_FIELDS;
  const [parent] = useAutoAnimate();
  const listRef = useRef<HTMLDivElement>(null);

  const updateFields = (fields: TSurveyFormField[]) => updateElement(elementIdx, setFormFields(fields));

  // A text input writes after a short pause, through the callback of an earlier render: read the fields as
  // they are by then, so it does not undo what was switched or deleted in between.
  const latestFieldsRef = useRef(element.fields);
  useEffect(() => {
    latestFieldsRef.current = element.fields;
  }, [element.fields]);

  const addField = () => {
    updateFields([...element.fields, createFormField(surveyLanguageCodes)]);
    const labelId = `field-${element.fields.length}-label`;
    // The new row is in the DOM only after this update.
    setTimeout(() => listRef.current?.querySelector<HTMLInputElement>(`#${labelId}`)?.focus(), 0);
  };

  const deleteField = (field: TSurveyFormField, fieldIdx: number) => {
    const blocker = findFormFieldRemovalBlocker(localSurvey, quotas, element.id, field.id);
    if (blocker) {
      toast.error(describeFieldBlocker(blocker, getFormFieldName(field, fieldIdx, t), t));
      return;
    }
    updateFields(element.fields.filter(({ id }) => id !== field.id));
  };

  return (
    <form>
      <ElementFormInput
        id="headline"
        value={element.headline}
        label={t("workspace.surveys.edit.question") + "*"}
        localSurvey={localSurvey}
        elementIdx={elementIdx}
        isInvalid={isInvalid}
        updateElement={updateElement}
        locale={locale}
        isStorageConfigured={isStorageConfigured}
        focusOnMount={!element.headline?.default || element.headline.default.trim() === ""}
        isExternalUrlsAllowed={isExternalUrlsAllowed}
      />

      {element.subheader === undefined ? (
        <Button
          size="sm"
          variant="secondary"
          className="mt-4"
          type="button"
          onClick={() => updateElement(elementIdx, { subheader: createI18nString("", surveyLanguageCodes) })}>
          <PlusIcon className="mr-1 size-4" />
          {t("workspace.surveys.edit.add_description")}
        </Button>
      ) : (
        <ElementFormInput
          id="subheader"
          value={element.subheader}
          label={t("common.description")}
          localSurvey={localSurvey}
          elementIdx={elementIdx}
          isInvalid={isInvalid}
          updateElement={updateElement}
          locale={locale}
          isStorageConfigured={isStorageConfigured}
          focusOnMount={!element.subheader?.default || element.subheader.default.trim() === ""}
          isExternalUrlsAllowed={isExternalUrlsAllowed}
        />
      )}

      <div className="mt-4" ref={listRef}>
        <div className="flex w-full items-center gap-2 text-left text-slate-800" aria-hidden="true">
          <span className="w-4 shrink-0" />
          <div className="flex w-full gap-x-2">
            <span className="w-full text-sm font-semibold">{t("common.label")}</span>
            <span className="w-full text-sm font-semibold">{t("common.placeholder")}</span>
          </div>
          <span className="w-28 shrink-0 text-sm font-semibold">{t("common.type")}</span>
          <span className="w-16 shrink-0 text-sm font-semibold">{t("common.required")}</span>
          <span className="w-9 shrink-0" />
        </div>

        <DndContext
          id={`form-fields-${element.id}`}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) return;
            updateFields(moveFormField(element.fields, String(active.id), String(over.id)));
          }}>
          <SortableContext items={element.fields} strategy={verticalListSortingStrategy}>
            <div className="mt-2 flex flex-col gap-2" ref={parent}>
              {element.fields.map((field, fieldIdx) => (
                <FormFieldRow
                  key={field.id}
                  field={field}
                  fieldIdx={fieldIdx}
                  elementIdx={elementIdx}
                  localSurvey={localSurvey}
                  isInvalid={isInvalid}
                  locale={locale}
                  isStorageConfigured={isStorageConfigured}
                  isDeletable={element.fields.length > 1}
                  onUpdate={(attributes) =>
                    updateFields(updateFormField(latestFieldsRef.current, field.id, attributes))
                  }
                  onDelete={() => deleteField(field, fieldIdx)}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <TooltipRenderer
            shouldRender={isFull}
            tooltipContent={t("workspace.surveys.edit.max_form_fields", { max: MAX_FORM_FIELDS })}>
            <Button size="sm" variant="secondary" type="button" disabled={isFull} onClick={addField}>
              {t("workspace.surveys.edit.add_field")}
              {isFull ? <LockIcon /> : <PlusIcon />}
            </Button>
          </TooltipRenderer>
        </div>
      </div>
    </form>
  );
};
