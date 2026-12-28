"use client";

import { useTranslation } from "react-i18next";
import { ALLOWED_FILE_EXTENSIONS, TAllowedFileExtension } from "@formbricks/types/storage";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { TValidationRule, TValidationRuleType } from "@formbricks/types/surveys/validation-rules";
import type { getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { RULE_TYPE_CONFIG } from "../lib/validation-rules-config";
import { ValidationRuleDateValueInput } from "./validation-rule-date-value-input";

interface ValidationRuleValueInputProps {
  rule: TValidationRule;
  ruleType: TValidationRuleType;
  config: (typeof RULE_TYPE_CONFIG)[TValidationRuleType];
  currentValue: number | string | undefined;
  errorAria: ReturnType<typeof getFieldErrorAria>;
  onChange: (value: string) => void;
  onFileExtensionChange: (extensions: TAllowedFileExtension[]) => void;
  onParamsChange: (params: TValidationRule["params"]) => void;
  element?: TSurveyElement;
}

export const ValidationRuleValueInput = ({
  rule,
  ruleType,
  config,
  currentValue,
  errorAria,
  onChange,
  onFileExtensionChange,
  onParamsChange,
  element,
}: Readonly<ValidationRuleValueInputProps>) => {
  const { t } = useTranslation();

  if (config.supportsRelative) {
    return (
      <ValidationRuleDateValueInput
        rule={rule}
        ruleType={ruleType}
        currentValue={currentValue}
        onChange={onChange}
        onParamsChange={onParamsChange}
      />
    );
  }

  // Date rules return above; everything left is a plain text or number input.
  const htmlInputType = config.valueType === "number" ? "number" : "text";

  // Option selector for single select validation rules
  if (config.valueType === "option") {
    const optionValue = typeof currentValue === "string" ? currentValue : "";
    return (
      <Select value={optionValue} onValueChange={onChange}>
        <SelectTrigger className="h-9 min-w-0 bg-white">
          <SelectValue placeholder={t("workspace.surveys.edit.validation.select_option")} />
        </SelectTrigger>
        <SelectContent>
          {element &&
            "choices" in element &&
            element.choices
              .filter((choice) => choice.id !== "other" && choice.id !== "none" && "label" in choice)
              .map((choice) => {
                const choiceLabel =
                  "label" in choice
                    ? choice.label.default || Object.values(choice.label)[0] || choice.id
                    : choice.id;
                return (
                  <SelectItem key={choice.id} value={choice.id}>
                    {choiceLabel}
                  </SelectItem>
                );
              })}
        </SelectContent>
      </Select>
    );
  }

  // File extension MultiSelect
  if (ruleType === "fileExtensionIs" || ruleType === "fileExtensionIsNot") {
    const extensionOptions = ALLOWED_FILE_EXTENSIONS.map((ext) => ({
      value: ext,
      label: `.${ext}`,
    }));
    const selectedExtensions = (rule.params as { extensions: string[] })?.extensions || [];
    return (
      <MultiSelect
        options={extensionOptions}
        value={selectedExtensions as TAllowedFileExtension[]}
        onChange={onFileExtensionChange}
        placeholder={t("workspace.surveys.edit.validation.select_file_extensions")}
        disabled={false}
      />
    );
  }

  // Default text/number input
  return (
    <Input
      type={htmlInputType}
      value={currentValue ?? ""}
      {...errorAria}
      onChange={(e) => onChange(e.target.value)}
      // Browsers accept scientific notation in a number field, so `1e5` would silently store
      // 100000 and a bare `e` would store 0 while the field still shows the typed text. `.` and
      // `-` stay allowed: decimal and negative thresholds are valid per the rule schemas.
      // Modifier chords are let through — Ctrl/Cmd+E moves the caret in Chrome/Safari text fields
      // and Ctrl/Cmd++ zooms, and swallowing those while this field has focus is not the intent.
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (config.valueType === "number" && ["e", "E", "+"].includes(e.key)) e.preventDefault();
      }}
      placeholder={config.valuePlaceholder}
      // 5rem is a preference, not a floor. This is the only grower in the value group, so it takes
      // every pixel the 180px unit selector leaves. When the group is squeezed instead, both shrink
      // in proportion to their bases, so the unit gives up the larger share (180/260) and this input
      // the smaller (80/260) — the input is the last to become unreadable, not the first.
      className="h-9 min-w-0 flex-[1_1_5rem] bg-white"
      min={config.valueType === "number" ? 0 : ""}
    />
  );
};
