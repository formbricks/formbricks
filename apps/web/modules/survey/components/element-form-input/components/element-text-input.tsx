"use client";

import { useAutoAnimate } from "@formkit/auto-animate/react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type TI18nString } from "@formbricks/types/i18n";
import { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { cn } from "@/lib/cn";
import { debounce } from "@/lib/utils/debounce";
import { useSyncScroll } from "@/lib/utils/hooks/useSyncScroll";
import { headlineToRecall, recallToHeadline } from "@/lib/utils/recall";
import { RecallWrapper } from "@/modules/survey/components/element-form-input/components/recall-wrapper";
import type { TEditorIssue } from "@/modules/survey/editor/lib/validation-issues";
import { FieldError, getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { getPlaceHolderById, isValueIncomplete } from "../utils";

interface ElementTextInputProps {
  readonly id: string;
  readonly value: TI18nString | undefined;
  /** The field's id without its choice or matrix index, for the incomplete-translation check. */
  readonly inputId: string;
  /** The field's text in every language, as the survey holds it. */
  readonly elementText: TI18nString;
  /** Writes the text typed in the current language back to the survey. */
  readonly onUpdate: (text: string) => void;
  readonly localSurvey: TSurvey;
  readonly elementId: string;
  readonly usedLanguageCode: string;
  readonly surveyLanguageCodes: string[];
  readonly isInvalid: boolean;
  readonly fieldIssue: TEditorIssue | undefined;
  readonly errorId: string;
  readonly issueFieldAttribute: string;
  readonly label: string;
  readonly ariaLabel?: string;
  readonly labelClassName?: string;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly onBlur?: React.FocusEventHandler<HTMLInputElement>;
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  readonly className?: string;
  /** Shows the error under the input, so the input keeps its place in a row with others. */
  readonly isErrorBelow?: boolean;
  readonly disabled: boolean;
}

/**
 * The one-line form of `ElementFormInput` (option texts, labels, placeholders): a text input with recall
 * highlighting, holding what is typed and writing it back to the survey after a short pause.
 */
export const ElementTextInput = ({
  id,
  value,
  inputId,
  elementText,
  onUpdate,
  localSurvey,
  elementId,
  usedLanguageCode,
  surveyLanguageCodes,
  isInvalid,
  fieldIssue,
  errorId,
  issueFieldAttribute,
  label,
  ariaLabel,
  labelClassName,
  placeholder,
  maxLength,
  onBlur,
  onKeyDown,
  className,
  isErrorBelow = false,
  disabled,
}: ElementTextInputProps) => {
  const { t } = useTranslation();
  const error = (
    <FieldError
      id={errorId}
      message={fieldIssue?.message}
      className={isErrorBelow ? "*:mt-1 *:mb-0" : undefined}
    />
  );
  const isTranslationIncomplete = useMemo(
    () => isValueIncomplete(inputId, isInvalid, surveyLanguageCodes, value),
    [value, inputId, isInvalid, surveyLanguageCodes]
  );

  const [text, setText] = useState(elementText);

  // Sync text state when elementText changes (e.g., on page reload or when value prop changes).
  // Adjusted during render.
  const [syncedElementText, setSyncedElementText] = useState(elementText);
  if (syncedElementText !== elementText) {
    setSyncedElementText(elementText);
    setText(elementText);
  }

  const highlightContainerRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Hook to synchronize the horizontal scroll position of highlightContainerRef and inputRef.
  useSyncScroll(highlightContainerRef, inputRef);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (onKeyDown) onKeyDown(e);
    },
    [onKeyDown]
  );

  const debouncedHandleUpdate = useMemo(
    () => debounce((nextValue: string) => onUpdate(nextValue), 100),
    [onUpdate]
  );

  const [animationParent] = useAutoAnimate();

  const handleMultiLangChange = useCallback(
    (newValue: string, recallItems?: TSurveyRecallItem[], fallbacks?: { [key: string]: string }) => {
      const updatedValue = {
        ...text,
        [usedLanguageCode]:
          recallItems && fallbacks ? headlineToRecall(newValue, recallItems, fallbacks) : newValue,
      };
      setText(updatedValue);
      debouncedHandleUpdate(updatedValue[usedLanguageCode]);
    },
    [text, usedLanguageCode, debouncedHandleUpdate]
  );

  return (
    <div className="w-full" data-issue-field={issueFieldAttribute}>
      {label && (
        <div className={cn("mt-3 mb-2 flex items-center justify-between", labelClassName)}>
          <Label htmlFor={id}>{label}</Label>
        </div>
      )}
      {!isErrorBelow && error}
      <RecallWrapper
        localSurvey={localSurvey}
        elementId={elementId}
        value={text[usedLanguageCode]}
        onChange={(nextValue, recallItems, fallbacks) => {
          handleMultiLangChange(nextValue, recallItems, fallbacks);
        }}
        onAddFallback={() => {
          inputRef.current?.focus();
        }}
        isRecallAllowed={false}
        usedLanguageCode={usedLanguageCode}
        render={({
          value: recallValue,
          onChange,
          highlightedJSX,
          children: recallComponents,
          isRecallSelectVisible,
        }) => {
          return (
            <div className="flex flex-col gap-4 bg-white" ref={animationParent}>
              <div className="flex w-full items-center gap-x-2">
                <div className="group relative w-full">
                  {/* The highlight container is absolutely positioned behind the input */}
                  <div className="h-10 w-full"></div>
                  <div
                    ref={highlightContainerRef}
                    className="absolute top-0 z-0 mt-0.5 flex h-10 w-full no-scrollbar overflow-scroll px-3 py-2 text-center text-sm whitespace-nowrap text-transparent"
                    dir="auto"
                    key={highlightedJSX.length}>
                    {highlightedJSX}
                  </div>

                  <Input
                    key={`${elementId}-${id}-${usedLanguageCode}`}
                    value={
                      recallToHeadline(
                        {
                          [usedLanguageCode]: recallValue,
                        },
                        localSurvey,
                        false,
                        usedLanguageCode
                      )[usedLanguageCode]
                    }
                    dir="auto"
                    onChange={(e) => onChange(e.target.value)}
                    id={id}
                    name={id}
                    placeholder={placeholder ?? getPlaceHolderById(id, t)}
                    aria-label={ariaLabel ?? label}
                    maxLength={maxLength}
                    ref={inputRef}
                    onBlur={onBlur}
                    className={`absolute top-0 text-black caret-black ${className}`}
                    isInvalid={
                      Boolean(fieldIssue) ||
                      (isInvalid &&
                        text[usedLanguageCode]?.trim() === "" &&
                        localSurvey.languages?.length > 1 &&
                        isTranslationIncomplete)
                    }
                    {...getFieldErrorAria(errorId, fieldIssue?.message)}
                    autoComplete={isRecallSelectVisible ? "off" : "on"}
                    autoFocus={false}
                    disabled={disabled}
                    onKeyDown={handleKeyDown}
                  />
                  {recallComponents}
                </div>
              </div>
            </div>
          );
        }}
      />
      {isErrorBelow && error}
    </div>
  );
};
