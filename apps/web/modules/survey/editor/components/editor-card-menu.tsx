"use client";

import { createId } from "@paralleldrive/cuid2";
import { ArrowDownIcon, ArrowUpIcon, CopyIcon, EllipsisIcon, LockIcon, TrashIcon } from "lucide-react";
import { useId, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyQuota } from "@formbricks/types/quota";
import { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyEndScreenCard, TSurveyRedirectUrlCard } from "@formbricks/types/surveys/types";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { useCopyId } from "@/modules/survey/editor/components/copy-id-button";
import { getBlockDisplayName } from "@/modules/survey/editor/lib/blocks";
import { getChoiceTypeSwitchUpdate } from "@/modules/survey/editor/lib/element-type-switch";
import { findTypeChangeBlocker } from "@/modules/survey/editor/lib/embedded-field-removal";
import { describeFieldBlocker } from "@/modules/survey/editor/lib/field-blocker-message";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { getElementDefaults, takesRequiredSwitch } from "@/modules/survey/lib/element-presets";
import { getGroupedElementTypes } from "@/modules/survey/lib/elements";
import { getFormFieldName } from "@/modules/survey/lib/form-field-name";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

type EditorCardMenuSurveyElement = TSurveyElement & {
  logic?: TSurveyBlockLogic[];
  buttonLabel?: TI18nString;
  backButtonLabel?: TI18nString;
};

interface EditorCardMenuProps {
  readonly survey: TSurvey;
  readonly cardIdx: number;
  readonly lastCard: boolean;
  readonly blockId?: string;
  readonly elementIdx?: number; // Index of element within its block
  readonly duplicateCard: (cardIdx: number) => void;
  readonly deleteCard: (cardIdx: number) => void;
  readonly moveCard: (cardIdx: number, up: boolean) => void;
  readonly card: EditorCardMenuSurveyElement | TSurveyEndScreenCard | TSurveyRedirectUrlCard;
  readonly updateCard: (cardIdx: number, updatedAttributes: Record<string, unknown>) => void;
  /** Adds an element card at `index`; element cards only. */
  readonly addElementCard?: (element: TSurveyElement, index?: number) => void;
  /** Adds an ending card at `index`; ending cards only. */
  readonly addEndingCard?: (index: number) => void;
  readonly addCardToBlock?: (element: TSurveyElement, blockId: string, afterElementIdx: number) => void;
  readonly moveElementToBlock?: (elementId: string, targetBlockId: string) => void;
  readonly cardType: "element" | "ending";
  readonly workspace?: TWorkspaceWithoutCustomCss;
  readonly isCxMode?: boolean;
  /** The survey's quotas: a form with a field one of them tests keeps its type. Element cards only. */
  readonly quotas?: TSurveyQuota[];
  /** The question existed when the survey was published: its type can no longer change. */
  readonly isTypeLocked?: boolean;
}

export const EditorCardMenu = ({
  survey,
  cardIdx,
  lastCard,
  blockId,
  elementIdx,
  duplicateCard,
  deleteCard,
  moveCard,
  workspace,
  card,
  updateCard,
  addElementCard,
  addEndingCard,
  addCardToBlock,
  moveElementToBlock,
  cardType,
  isCxMode = false,
  quotas = [],
  isTypeLocked = false,
}: EditorCardMenuProps) => {
  const { t } = useTranslation();
  const copyId = useCopyId();
  const [logicWarningModal, setLogicWarningModal] = useState(false);
  const menuId = useId();
  // An ending card has no element fields; this is the card as an element card, or `undefined`.
  const elementCard = card.type === "endScreen" || card.type === "redirectToUrl" ? undefined : card;
  const [changeToType, setChangeToType] = useState(elementCard?.type);

  const elements = getElementsFromBlocks(survey.blocks);
  const isDeleteDisabled =
    cardType === "element" ? elements.length === 1 : survey.type === "link" && survey.endings.length === 1;

  const groupedElementTypes = getGroupedElementTypes(t, isCxMode);

  const changeElementType = (type?: TSurveyElementTypeEnum) => {
    if (!type || !elementCard) return;

    const inUse = findTypeChangeBlocker(survey, quotas, elementCard);
    if (inUse) {
      const fieldName = getFormFieldName(inUse.field, inUse.fieldIdx, t);
      toast.error(describeFieldBlocker(inUse.blocker, fieldName, t));
      return;
    }

    const { headline, required, subheader, imageUrl, videoUrl, buttonLabel, backButtonLabel } = elementCard;

    const elementDefaults = getElementDefaults(type, workspace, t);

    const choiceSwitch = getChoiceTypeSwitchUpdate(card, type);
    if (choiceSwitch) {
      updateCard(cardIdx, choiceSwitch);
      return;
    }

    updateCard(cardIdx, {
      ...elementDefaults,
      type,
      headline,
      subheader,
      required: takesRequiredSwitch(type) && required,
      imageUrl,
      videoUrl,
      buttonLabel,
      backButtonLabel,
      logic: undefined,
      validation: undefined,
    });
  };

  const addElementCardBelow = (type: TSurveyElementTypeEnum) => {
    const elementDefaults = getElementDefaults(type, workspace, t);

    const newElement = {
      ...elementDefaults,
      type,
      id: createId(),
      required: takesRequiredSwitch(type),
    };

    // Add element to block or as new block
    if (addCardToBlock && blockId && elementIdx !== undefined) {
      // Pass blockId and element index within the block
      addCardToBlock(newElement as TSurveyElement, blockId, elementIdx);
    } else {
      addElementCard?.(newElement as TSurveyElement, cardIdx + 1);
    }
  };

  const addEndingCardBelow = () => {
    addEndingCard?.(cardIdx + 1);
  };

  const onConfirm = () => {
    changeElementType(changeToType);
    setLogicWarningModal(false);
  };

  return (
    <div className="flex">
      <TooltipRenderer tooltipContent={t("common.move_up")}>
        <Button
          variant="ghost"
          size="icon"
          disabled={cardIdx === 0}
          onClick={(e) => {
            if (cardIdx !== 0) {
              e.stopPropagation();
              moveCard(cardIdx, true);
            }
          }}
          className="disabled:border-none">
          <ArrowUpIcon />
        </Button>
      </TooltipRenderer>
      <TooltipRenderer tooltipContent={t("common.move_down")} triggerClass="disabled:border-none">
        <Button
          variant="ghost"
          size="icon"
          disabled={lastCard}
          onClick={(e) => {
            if (!lastCard) {
              e.stopPropagation();
              moveCard(cardIdx, false);
            }
          }}
          className="disabled:border-none">
          <ArrowDownIcon />
        </Button>
      </TooltipRenderer>
      <TooltipRenderer
        tooltipContent={t("workspace.surveys.edit.duplicate_question")}
        triggerClass="disabled:border-none">
        <Button
          variant="ghost"
          size="icon"
          onClick={(e) => {
            e.stopPropagation();
            duplicateCard(cardIdx);
          }}
          className="disabled:border-none">
          <CopyIcon />
        </Button>
      </TooltipRenderer>
      <TooltipRenderer tooltipContent={t("common.delete")} triggerClass="disabled:border-none">
        <Button
          variant="ghost"
          size="icon"
          disabled={isDeleteDisabled}
          onClick={(e) => {
            e.stopPropagation();
            if (isDeleteDisabled) return;
            deleteCard(cardIdx);
          }}
          className="disabled:border-none">
          <TrashIcon />
        </Button>
      </TooltipRenderer>
      <DropdownMenu>
        <DropdownMenuTrigger className="size-10 rounded-lg border border-transparent p-2 hover:border-slate-200">
          <EllipsisIcon className="mx-auto size-4 text-slate-700 hover:text-slate-600" />
        </DropdownMenuTrigger>

        <DropdownMenuContent className="w-56">
          <div className="flex flex-col">
            {cardType === "element" && isTypeLocked && (
              <TooltipRenderer
                triggerClass="block"
                tooltipContent={
                  <>
                    <p className="mb-1 font-semibold">
                      {t("workspace.surveys.edit.locked_after_publishing")}
                    </p>
                    <p>{t("workspace.surveys.edit.lock_explanation_type")}</p>
                  </>
                }>
                <DropdownMenuItem
                  disabled
                  data-testid="change-question-type-locked"
                  icon={<LockIcon className="size-4" />}>
                  {t("workspace.surveys.edit.change_question_type")}
                </DropdownMenuItem>
              </TooltipRenderer>
            )}
            {cardType === "element" && !isTypeLocked && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="min-h-8 cursor-pointer text-slate-700"
                  onClick={(e) => e.preventDefault()}>
                  {t("workspace.surveys.edit.change_question_type")}
                </DropdownMenuSubTrigger>

                <DropdownMenuSubContent className="ml-2">
                  {groupedElementTypes
                    .map((group) => ({
                      ...group,
                      elements: group.elements.filter((elementType) => elementType.id !== card.type),
                    }))
                    .filter((group) => group.elements.length > 0)
                    .map((group, index) => (
                      <DropdownMenuGroup
                        key={group.category.id}
                        aria-labelledby={`${menuId}-change-${group.category.id}`}>
                        {index > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuLabel
                          id={`${menuId}-change-${group.category.id}`}
                          className="pt-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                          {group.category.label}
                        </DropdownMenuLabel>
                        {group.elements.map((elementType) => (
                          <DropdownMenuItem
                            key={elementType.id}
                            onClick={() => {
                              setChangeToType(elementType.id);
                              if (elementCard?.logic) {
                                setLogicWarningModal(true);
                                return;
                              }

                              changeElementType(elementType.id);
                            }}
                            icon={<elementType.icon className="size-4" />}>
                            <span className="ml-2">{elementType.label}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            {cardType === "ending" && (
              <DropdownMenuItem
                className="min-h-8 justify-between"
                onClick={(e) => {
                  e.preventDefault();
                  addEndingCardBelow();
                }}>
                <span className="text-sm">{t("workspace.surveys.edit.add_ending_below")}</span>
              </DropdownMenuItem>
            )}

            {cardType === "element" && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="min-h-8 cursor-pointer text-slate-700"
                  onClick={(e) => e.preventDefault()}>
                  {t("workspace.surveys.edit.add_question_below")}
                </DropdownMenuSubTrigger>

                <DropdownMenuSubContent className="ml-2">
                  {groupedElementTypes.map((group, index) => (
                    <DropdownMenuGroup
                      key={group.category.id}
                      aria-labelledby={`${menuId}-add-${group.category.id}`}>
                      {index > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuLabel
                        id={`${menuId}-add-${group.category.id}`}
                        className="pt-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                        {group.category.label}
                      </DropdownMenuLabel>
                      {group.elements.map((elementType) => (
                        <DropdownMenuItem
                          key={elementType.id}
                          className="min-h-8"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (cardType === "element") {
                              addElementCardBelow(elementType.id);
                            }
                          }}>
                          <elementType.icon className="size-4" />
                          <span className="ml-2">{elementType.label}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            {cardType === "element" && moveElementToBlock && survey.blocks.length > 1 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="min-h-8 cursor-pointer text-slate-700"
                  onClick={(e) => e.preventDefault()}>
                  {t("workspace.surveys.edit.move_question_to_block")}
                </DropdownMenuSubTrigger>

                <DropdownMenuSubContent className="ml-2">
                  {survey.blocks.map((block, idx) => {
                    // Don't show current block in the list
                    if (block.id === blockId) return null;

                    const blockName = getBlockDisplayName(block, idx, t);
                    return (
                      <DropdownMenuItem
                        key={block.id}
                        className="min-h-8"
                        onClick={(e) => {
                          e.stopPropagation();
                          moveElementToBlock(card.id, block.id);
                        }}>
                        {blockName}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            {cardType === "element" && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="h-auto min-h-8 items-start bg-slate-100 py-1.5"
                  data-testid="copy-question-id"
                  onClick={(e) => {
                    e.stopPropagation();
                    void copyId(card.id);
                  }}
                  icon={<CopyIcon className="mt-0.5 size-4" />}>
                  <span className="flex flex-col">
                    <span>{t("workspace.surveys.edit.copy_question_id")}</span>
                    <span
                      className="font-mono text-xs font-normal text-slate-500"
                      data-testid="question-id-value">
                      {card.id}
                    </span>
                  </span>
                </DropdownMenuItem>
              </>
            )}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmationModal
        open={logicWarningModal}
        setOpen={setLogicWarningModal}
        title={t("workspace.surveys.edit.logic_error_warning")}
        body={t("workspace.surveys.edit.logic_error_warning_text")}
        buttonText={t("workspace.surveys.edit.change_anyway")}
        onConfirm={onConfirm}
      />
    </div>
  );
};
