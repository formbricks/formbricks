"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVerticalIcon, PlusIcon, TrashIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getOptionsCopiedFrom } from "@formbricks/types/surveys/copied-options";
import {
  TSurveyElement,
  TSurveyElementChoice,
  TSurveyMultipleChoiceElement,
  TSurveyRankingElement,
} from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { cn } from "@/lib/cn";
import { createI18nString } from "@/lib/i18n/utils";
import { ElementFormInput } from "@/modules/survey/components/element-form-input";
import { CopyIdButton } from "@/modules/survey/editor/components/copy-id-button";
import { LockedActionTooltip } from "@/modules/survey/editor/components/locked-action-tooltip";
import {
  HiddenOptionBadge,
  OptionHideButton,
  type TSetOptionHidden,
} from "@/modules/survey/editor/components/option-hide-button";
import { useOptionTextUnlocks } from "@/modules/survey/editor/components/option-text-unlocks-context";
import { PublishedLockNotice } from "@/modules/survey/editor/components/published-lock-notice";
import { TElementLock } from "@/modules/survey/editor/lib/published-lock";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { InfoTooltipRenderer } from "@/modules/ui/components/info-tooltip";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { isLabelValidForAllLanguages } from "../lib/validation";

interface ChoiceProps {
  readonly choice: TSurveyElementChoice;
  readonly choiceIdx: number;
  readonly elementIdx: number;
  readonly updateChoice: (choiceIdx: number, updatedAttributes: Partial<TSurveyElementChoice>) => void;
  readonly deleteChoice: (choiceIdx: number) => void;
  readonly addChoice: (choiceIdx: number) => void;
  readonly isInvalid: boolean;
  readonly localSurvey: TSurvey;
  readonly surveyLanguages: TSurveyLanguage[];
  readonly element: TSurveyMultipleChoiceElement | TSurveyRankingElement;
  readonly updateElement: (elementIdx: number, updatedAttributes: Partial<TSurveyElement>) => void;
  readonly surveyLanguageCodes: string[];
  readonly locale: TUserLocale;
  readonly isStorageConfigured: boolean;
  /** What the published lock leaves open for this question (ENG-6790). */
  readonly lock: TElementLock;
  /** The Hide quick action (ENG-6949); without it, the option has none. */
  readonly onSetOptionHidden?: TSetOptionHidden;
  /**
   * Carry forward (ENG-7427): the question this option is carried from, as its badge reads it. A
   * carried option follows its source: its text, its place and whether it exists are set there.
   */
  readonly carriedFrom?: string;
}

export const ElementOptionChoice = ({
  addChoice,
  choice,
  choiceIdx,
  deleteChoice,
  isInvalid,
  localSurvey,
  elementIdx,
  surveyLanguages,
  updateChoice,
  element,
  surveyLanguageCodes,
  updateElement,
  locale,
  isStorageConfigured,
  lock,
  onSetOptionHidden,
  carriedFrom,
}: ChoiceProps) => {
  const { t } = useTranslation();
  const { unlockOptionText } = useOptionTextUnlocks();
  const isSpecialChoice = choice.id === "other" || choice.id === "none";
  const isCarried = carriedFrom !== undefined;
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: choice.id,
    disabled: isSpecialChoice || isCarried,
  });

  const style = {
    transition: transition ?? "transform 100ms ease",
    transform: CSS.Translate.toString(transform),
  };

  const focusChoiceInput = (targetIdx: number) => {
    const input = document.querySelector(`input[id="choice-${targetIdx}"]`) as HTMLInputElement;
    input?.focus();
  };

  const addChoiceAndFocus = (idx: number) => {
    addChoice(idx);
    // Wait for DOM update before focusing the new input
    setTimeout(() => focusChoiceInput(idx + 1), 0);
  };

  const getPlaceholder = () => {
    if (choice.id === "other") return t("common.other");
    if (choice.id === "none") return t("common.none_of_the_above");
    return t("workspace.surveys.edit.option_idx", { choiceIndex: choiceIdx + 1 });
  };

  const isTextLocked = !isCarried && lock.isOptionTextLocked("choices", choice.id, "default");

  // Unlocking a source option's text unlocks its carried copies too: they take the new text with it.
  const unlockWithCarriedCopies = () =>
    [element, ...getElementsFromBlocks(localSurvey.blocks)]
      .filter(
        (candidate) =>
          candidate.id === element.id ||
          (getOptionsCopiedFrom(candidate) === element.id &&
            "choices" in candidate &&
            candidate.choices.some((option) => option.id === choice.id))
      )
      .forEach((candidate) =>
        unlockOptionText({
          elementId: candidate.id,
          list: "choices",
          optionId: choice.id,
          language: "default",
        })
      );
  const isDeleteLocked = lock.isOptionLocked("choices", choice.id);

  const isHidden = choice.hidden === true;

  const normalChoice = element.choices?.filter((c) => c.id !== "other" && c.id !== "none") || [];

  return (
    <div className="flex w-full items-center gap-2" ref={setNodeRef} style={style}>
      {/* drag handle */}
      <div className={cn((isSpecialChoice || isCarried) && "invisible")} {...listeners} {...attributes}>
        <GripVerticalIcon className="size-4 cursor-move text-slate-400" />
      </div>

      {/* A Hidden option reads as hidden (ENG-6949): muted, with the Flow tab's Hidden badge. */}
      <div className={cn("flex w-full gap-x-2", isHidden && "opacity-60")}>
        <ElementFormInput
          key={choice.id}
          id={`choice-${choiceIdx}`}
          placeholder={getPlaceholder()}
          label={""}
          localSurvey={localSurvey}
          elementIdx={elementIdx}
          value={choice.label}
          updateChoice={updateChoice}
          isInvalid={
            isInvalid && !isLabelValidForAllLanguages(element.choices?.[choiceIdx]?.label, surveyLanguages)
          }
          className={`${isSpecialChoice ? "border border-dashed" : ""} mt-0`}
          locale={locale}
          isStorageConfigured={isStorageConfigured}
          disabled={isTextLocked || isCarried}
          onKeyDown={(e) => {
            if (e.key === "Enter" && choice.id !== "other") {
              e.preventDefault();
              const lastChoiceIdx = element.choices?.findLastIndex((c) => c.id !== "other") ?? -1;

              if (choiceIdx === lastChoiceIdx) {
                addChoiceAndFocus(choiceIdx);
              } else {
                focusChoiceInput(choiceIdx + 1);
              }
            }

            if (e.key === "ArrowDown") {
              e.preventDefault();
              if (choiceIdx + 1 < (element.choices?.length ?? 0)) {
                focusChoiceInput(choiceIdx + 1);
              }
            }

            if (e.key === "ArrowUp") {
              e.preventDefault();
              if (choiceIdx > 0) {
                focusChoiceInput(choiceIdx - 1);
              }
            }
          }}
        />
        {choice.id === "other" && (
          <ElementFormInput
            id="otherOptionPlaceholder"
            localSurvey={localSurvey}
            placeholder={t("workspace.surveys.edit.please_specify")}
            label={""}
            elementIdx={elementIdx}
            value={
              element.otherOptionPlaceholder ??
              createI18nString(t("workspace.surveys.edit.please_specify"), surveyLanguageCodes)
            }
            updateElement={updateElement}
            isInvalid={
              isInvalid && !isLabelValidForAllLanguages(element.choices?.[choiceIdx]?.label, surveyLanguages)
            }
            className="border border-dashed"
            locale={locale}
            isStorageConfigured={isStorageConfigured}
          />
        )}
      </div>
      <div className="flex items-center gap-2">
        {isHidden && <HiddenOptionBadge />}
        {isCarried && (
          <InfoTooltipRenderer tooltipContent={t("workspace.surveys.edit.carried_option_tooltip")}>
            <Badge
              type="gray"
              size="tiny"
              text={t("workspace.surveys.edit.carried_from_badge", { question: carriedFrom })}
              className="shrink-0 whitespace-nowrap"
            />
          </InfoTooltipRenderer>
        )}
        {isTextLocked && <PublishedLockNotice kind="optionText" onUnlock={unlockWithCarriedCopies} />}
        {/* An option added since launch has no lock; keep its row in line with the locked ones. */}
        {lock.isActive && !isTextLocked && <span aria-hidden="true" className="size-9 shrink-0" />}
        <CopyIdButton id={choice.id} label={t("workspace.surveys.edit.copy_option_id")} />
        {onSetOptionHidden && (
          <OptionHideButton item={choice} listKey="choices" onSetHidden={onSetOptionHidden} />
        )}
        {/* A carried option comes and goes with its source, so it has no delete. */}
        {!isCarried && (normalChoice.length > 1 || isSpecialChoice) && (
          <LockedActionTooltip
            isLocked={isDeleteLocked}
            tooltipContent={
              isDeleteLocked
                ? t("workspace.surveys.edit.lock_explanation_option_delete")
                : t("workspace.surveys.edit.delete_choice")
            }>
            <Button
              variant="secondary"
              size="icon"
              aria-label="Delete choice"
              disabled={isDeleteLocked}
              onClick={(e) => {
                e.preventDefault();
                deleteChoice(choiceIdx);
              }}>
              <TrashIcon />
            </Button>
          </LockedActionTooltip>
        )}
        {/* Its badge takes the delete's place; keep the row in line with the others. */}
        {isCarried && <span aria-hidden="true" className="size-9 shrink-0" />}
        {!isSpecialChoice && !isCarried && (
          <TooltipRenderer tooltipContent={t("workspace.surveys.edit.add_choice_below")}>
            <Button
              variant="secondary"
              size="icon"
              aria-label="Add choice below"
              onClick={(e) => {
                e.preventDefault();
                addChoiceAndFocus(choiceIdx);
              }}>
              <PlusIcon />
            </Button>
          </TooltipRenderer>
        )}
      </div>
    </div>
  );
};
