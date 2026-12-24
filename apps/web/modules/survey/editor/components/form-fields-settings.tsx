"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  TSurveyElementTypeEnum,
  type TSurveyFormField,
  type TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import type { TValidationRule } from "@formbricks/types/surveys/validation-rules";
import { ValidationLogicSelector } from "@/modules/survey/editor/components/validation-logic-selector";
import { ValidationRuleFieldSelector } from "@/modules/survey/editor/components/validation-rule-field-selector";
import { ValidationRuleRow } from "@/modules/survey/editor/components/validation-rule-row";
import {
  addFormFieldRule,
  getRuleTypesToAdd,
  moveFormFieldRule,
  updateFormField,
} from "@/modules/survey/editor/lib/form-fields-editing";
import {
  getRuleLabels,
  withRuleParams,
  withRuleType,
  withRuleValue,
} from "@/modules/survey/editor/lib/validation-rules-helpers";
import { getFormFieldName } from "@/modules/survey/lib/form-field-name";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface FormFieldsSettingsProps {
  readonly element: TSurveyFormFieldsElement;
  readonly onUpdateFields: (fields: TSurveyFormField[]) => void;
}

/**
 * The settings of a Form fields question: a longer answer for its text fields, and the validation rules of
 * the fields that have any. Every field has to pass its own rules. Long answer opens a list to pick from;
 * validation rules start with one on the first field, as on every other question type. Turning a setting off
 * clears it on every field.
 */
export const FormFieldsSettings = ({ element, onUpdateFields }: FormFieldsSettingsProps) => {
  const { t } = useTranslation();
  const fields = element.fields.map((field, index) => ({ field, name: getFormFieldName(field, index, t) }));
  const textFields = fields.filter(({ field }) => field.inputType === "text");

  const hasRules = fields.some(({ field }) => Boolean(field.validation?.rules.length));
  const ruleLabels = getRuleLabels(t);
  const hasLongAnswer = textFields.some(({ field }) => field.longAnswer === true);
  const [isLongAnswerOpen, setIsLongAnswerOpen] = useState(hasLongAnswer);

  const toggleLongAnswer = (checked: boolean) => {
    setIsLongAnswerOpen(checked);
    if (!checked && hasLongAnswer) {
      onUpdateFields(
        element.fields.map((field) => (field.longAnswer ? { ...field, longAnswer: false } : field))
      );
    }
  };

  const toggleRules = (checked: boolean) => {
    if (checked) {
      onUpdateFields(addFormFieldRule(element.fields, element.fields[0].id, 0));
      return;
    }
    onUpdateFields(
      element.fields.map((field) =>
        field.validation ? { ...field, validation: { ...field.validation, rules: [] } } : field
      )
    );
  };

  // One flat list of keyed rows, so a rule moved to another field keeps its row and the focus in it.
  const renderFieldRules = (field: TSurveyFormField, name: string) => {
    const { rules = [], logic = "and" } = field.validation ?? {};
    const setValidation = (validation: TSurveyFormField["validation"]) =>
      onUpdateFields(updateFormField(element.fields, field.id, { validation }));
    const setRules = (nextRules: TValidationRule[]) => setValidation({ rules: nextRules, logic });
    const deleteRule = (ruleId: string) => setRules(rules.filter(({ id }) => id !== ruleId));
    const fieldOptions = fields
      .filter((option) => option.field.id === field.id || getRuleTypesToAdd(option.field).length > 0)
      .map((option) => ({ value: option.field.id, label: option.name }));

    const rows = rules.map((rule, index) => (
      <ValidationRuleRow
        key={rule.id}
        rule={rule}
        index={index}
        elementType={TSurveyElementTypeEnum.FormFields}
        inputType={field.inputType}
        fieldSelector={
          <ValidationRuleFieldSelector
            value={field.id}
            onChange={(fieldId = field.id) =>
              onUpdateFields(moveFormFieldRule(element.fields, rule.id, fieldId))
            }
            fieldOptions={fieldOptions}
            className="basis-32"
          />
        }
        validationRules={rules}
        ruleLabels={ruleLabels}
        onRuleTypeChange={(ruleId, type) => setRules(withRuleType(rules, ruleId, type))}
        onRuleValueChange={(ruleId, value) => setRules(withRuleValue(rules, ruleId, value))}
        onRuleParamsChange={(ruleId, params) => setRules(withRuleParams(rules, ruleId, params))}
        onDelete={deleteRule}
        onAdd={(insertAfterIndex) =>
          onUpdateFields(addFormFieldRule(element.fields, field.id, insertAfterIndex + 1))
        }
        canAddMore={getRuleTypesToAdd(field).length > 0}
      />
    ));
    if (rules.length < 2) return rows;

    return [
      <div key={`logic-${field.id}`} className="flex w-full items-center gap-2">
        <p className="min-w-0 truncate text-sm font-medium text-slate-700">{name}</p>
        <div className="shrink-0">
          <ValidationLogicSelector
            value={logic}
            onChange={(value) => setValidation({ rules, logic: value })}
          />
        </div>
      </div>,
      ...rows,
    ];
  };

  return (
    <div className="flex flex-col gap-4">
      <TooltipRenderer
        shouldRender={textFields.length === 0}
        tooltipContent={t("workspace.surveys.edit.long_answer_text_only")}>
        <AdvancedOptionToggle
          isChecked={textFields.length > 0 && (isLongAnswerOpen || hasLongAnswer)}
          onToggle={toggleLongAnswer}
          htmlId={`longAnswer-${element.id}`}
          title={t("workspace.surveys.edit.long_answer")}
          description={t("workspace.surveys.edit.long_answer_toggle_description")}
          disabled={textFields.length === 0}
          customContainerClass="p-0"
          childrenContainerClass="flex-col items-start gap-2 space-x-0 p-3">
          {textFields.map(({ field, name }) => (
            <div key={field.id} className="flex items-center gap-2">
              <Switch
                id={`longAnswer-${element.id}-${field.id}`}
                checked={field.longAnswer === true}
                onCheckedChange={(longAnswer) =>
                  onUpdateFields(updateFormField(element.fields, field.id, { longAnswer }))
                }
              />
              <Label htmlFor={`longAnswer-${element.id}-${field.id}`}>{name}</Label>
            </div>
          ))}
        </AdvancedOptionToggle>
      </TooltipRenderer>

      <AdvancedOptionToggle
        isChecked={hasRules}
        onToggle={toggleRules}
        htmlId={`validation-rules-${element.id}`}
        title={t("workspace.surveys.edit.validation_rules")}
        description={t("workspace.surveys.edit.validation_rules_description")}
        customContainerClass="p-0 mt-4"
        childrenContainerClass="flex-col gap-2 space-x-0 p-3">
        {fields.flatMap(({ field, name }) => renderFieldRules(field, name))}
      </AdvancedOptionToggle>
    </div>
  );
};
