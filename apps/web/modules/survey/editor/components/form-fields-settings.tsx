"use client";

import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  TSurveyElementTypeEnum,
  type TSurveyFormField,
  type TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import type { TValidationRule } from "@formbricks/types/surveys/validation-rules";
import { cn } from "@/lib/cn";
import { ValidationLogicSelector } from "@/modules/survey/editor/components/validation-logic-selector";
import { ValidationRuleRow } from "@/modules/survey/editor/components/validation-rule-row";
import { updateFormField } from "@/modules/survey/editor/lib/form-fields-editing";
import {
  createRule,
  getRuleLabels,
  withRuleParams,
  withRuleType,
  withRuleValue,
} from "@/modules/survey/editor/lib/validation-rules-helpers";
import { getAvailableRuleTypes } from "@/modules/survey/editor/lib/validation-rules-utils";
import { getFormFieldName } from "@/modules/survey/lib/form-field-name";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

type TFieldValidation = NonNullable<TSurveyFormField["validation"]>;

const getRuleTypesToAdd = (field: TSurveyFormField, rules: TValidationRule[]) =>
  getAvailableRuleTypes(TSurveyElementTypeEnum.FormFields, rules, field.inputType);

interface FieldRulesProps {
  readonly field: TSurveyFormField;
  readonly name: string;
  readonly className?: string;
  readonly onChange: (validation: TFieldValidation) => void;
}

/** One form field's rules, with the All / Any switch of their own once there are two. */
const FieldRules = ({ field, name, className, onChange }: FieldRulesProps) => {
  const { t } = useTranslation();
  const rules = field.validation?.rules ?? [];
  const logic = field.validation?.logic ?? "and";
  const ruleTypesToAdd = getRuleTypesToAdd(field, rules);

  const setRules = (nextRules: TValidationRule[]) => onChange({ rules: nextRules, logic });
  const addRule = (index: number) =>
    setRules([...rules.slice(0, index), createRule(ruleTypesToAdd[0]), ...rules.slice(index)]);

  return (
    <div className={cn("flex w-full flex-col gap-2", className)}>
      <p className="text-sm font-medium text-slate-700">{name}</p>
      {rules.length >= 2 && (
        <ValidationLogicSelector value={logic} onChange={(value) => onChange({ rules, logic: value })} />
      )}
      {rules.map((rule, index) => (
        <ValidationRuleRow
          key={rule.id}
          rule={rule}
          index={index}
          elementType={TSurveyElementTypeEnum.FormFields}
          inputType={field.inputType}
          validationRules={rules}
          ruleLabels={getRuleLabels(t)}
          onRuleTypeChange={(ruleId, type) => setRules(withRuleType(rules, ruleId, type))}
          onRuleValueChange={(ruleId, value) => setRules(withRuleValue(rules, ruleId, value))}
          onRuleParamsChange={(ruleId, params) => setRules(withRuleParams(rules, ruleId, params))}
          onDelete={(ruleId) => setRules(rules.filter(({ id }) => id !== ruleId))}
          onAdd={(insertAfterIndex) => addRule(insertAfterIndex + 1)}
          canAddMore={ruleTypesToAdd.length > 0}
        />
      ))}
    </div>
  );
};

interface FormFieldsSettingsProps {
  readonly element: TSurveyFormFieldsElement;
  readonly onUpdateFields: (fields: TSurveyFormField[]) => void;
}

/**
 * The settings of a Form fields question: a longer answer for its text fields, and the validation rules of
 * the fields that have any. Every field has to pass its own rules. Turning a setting on changes no field by
 * itself, it opens the list to pick from; turning it off clears it on every field.
 */
export const FormFieldsSettings = ({ element, onUpdateFields }: FormFieldsSettingsProps) => {
  const { t } = useTranslation();
  const fields = element.fields.map((field, index) => ({ field, name: getFormFieldName(field, index, t) }));
  const textFields = fields.filter(({ field }) => field.inputType === "text");

  const fieldsWithRules = fields.filter(({ field }) => Boolean(field.validation?.rules.length));
  const fieldsToAddTo = fields.filter(
    ({ field }) => getRuleTypesToAdd(field, field.validation?.rules ?? []).length > 0
  );
  const hasLongAnswer = textFields.some(({ field }) => field.longAnswer === true);
  const [isLongAnswerOpen, setIsLongAnswerOpen] = useState(hasLongAnswer);
  const [isRulesOpen, setIsRulesOpen] = useState(fieldsWithRules.length > 0);

  const toggleLongAnswer = (checked: boolean) => {
    setIsLongAnswerOpen(checked);
    if (!checked && hasLongAnswer) {
      onUpdateFields(
        element.fields.map((field) => (field.longAnswer ? { ...field, longAnswer: false } : field))
      );
    }
  };

  const setValidation = (fieldId: string, validation: TFieldValidation) =>
    onUpdateFields(updateFormField(element.fields, fieldId, { validation }));

  const addRule = (field: TSurveyFormField) => {
    const rules = field.validation?.rules ?? [];
    setValidation(field.id, {
      rules: [...rules, createRule(getRuleTypesToAdd(field, rules)[0])],
      logic: field.validation?.logic ?? "and",
    });
  };

  const toggleRules = (checked: boolean) => {
    setIsRulesOpen(checked);
    if (!checked && fieldsWithRules.length > 0) {
      onUpdateFields(
        element.fields.map((field) =>
          field.validation ? { ...field, validation: { ...field.validation, rules: [] } } : field
        )
      );
    }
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
        isChecked={isRulesOpen || fieldsWithRules.length > 0}
        onToggle={toggleRules}
        htmlId={`validation-rules-${element.id}`}
        title={t("workspace.surveys.edit.validation_rules")}
        description={t("workspace.surveys.edit.validation_rules_description")}
        customContainerClass="p-0 mt-4"
        childrenContainerClass="flex-col gap-3 space-x-0 p-3">
        {fieldsWithRules.map(({ field, name }, index) => (
          <FieldRules
            key={field.id}
            field={field}
            name={name}
            className={index > 0 ? "border-t border-slate-200 pt-3" : undefined}
            onChange={(validation) => setValidation(field.id, validation)}
          />
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="secondary"
              type="button"
              className="w-fit self-start"
              disabled={fieldsToAddTo.length === 0}>
              {t("workspace.surveys.edit.validation.add_rule")}
              <PlusIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-80">
            {fieldsToAddTo.map(({ field, name }) => (
              <DropdownMenuItem key={field.id} onSelect={() => addRule(field)}>
                <span className="truncate">{name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </AdvancedOptionToggle>
    </div>
  );
};
