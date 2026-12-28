"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { AlertCircleIcon, GripIcon, PencilIcon } from "lucide-react";
import {
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
  memo,
  useCallback,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyQuota } from "@formbricks/types/quota";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { TUserLocale } from "@formbricks/types/user";
import { cn } from "@/lib/cn";
import { recallToHeadline } from "@/lib/utils/recall";
import { type TWorkspaceWithoutCustomCss } from "@/modules/custom-css/lib/types";
import { createReservedFieldLabeler } from "@/modules/embedded-data/lib/field-display";
import { AddElementToBlockButton } from "@/modules/survey/editor/components/add-element-to-block-button";
import { AddressElementForm } from "@/modules/survey/editor/components/address-element-form";
import { AdvancedSettings } from "@/modules/survey/editor/components/advanced-settings";
import { BlockMenu } from "@/modules/survey/editor/components/block-menu";
import { BlockSettings } from "@/modules/survey/editor/components/block-settings";
import { CalElementForm } from "@/modules/survey/editor/components/cal-element-form";
import { CESElementForm } from "@/modules/survey/editor/components/ces-element-form";
import { ConsentElementForm } from "@/modules/survey/editor/components/consent-element-form";
import { ContactInfoElementForm } from "@/modules/survey/editor/components/contact-info-element-form";
import { CSATElementForm } from "@/modules/survey/editor/components/csat-element-form";
import { CTAElementForm } from "@/modules/survey/editor/components/cta-element-form";
import { DateElementForm } from "@/modules/survey/editor/components/date-element-form";
import { EditorCardMenu } from "@/modules/survey/editor/components/editor-card-menu";
import { useEditorIssues } from "@/modules/survey/editor/components/editor-issues-context";
import { FileUploadElementForm } from "@/modules/survey/editor/components/file-upload-element-form";
import { FormFieldsElementForm } from "@/modules/survey/editor/components/form-fields-element-form";
import { MatrixElementForm } from "@/modules/survey/editor/components/matrix-element-form";
import { MultipleChoiceElementForm } from "@/modules/survey/editor/components/multiple-choice-element-form";
import { NPSElementForm } from "@/modules/survey/editor/components/nps-element-form";
import { OpenElementForm } from "@/modules/survey/editor/components/open-element-form";
import { type TSetOptionHidden } from "@/modules/survey/editor/components/option-hide-button";
import { useOptionTextUnlocks } from "@/modules/survey/editor/components/option-text-unlocks-context";
import { PictureSelectionForm } from "@/modules/survey/editor/components/picture-selection-form";
import { QuestionTabs } from "@/modules/survey/editor/components/question-tabs";
import { RankingElementForm } from "@/modules/survey/editor/components/ranking-element-form";
import { RatingElementForm } from "@/modules/survey/editor/components/rating-element-form";
import { QuestionShowIfSettings, ShowIfBadge } from "@/modules/survey/editor/components/show-if-settings";
import { SignatureElementForm } from "@/modules/survey/editor/components/signature-element-form";
import { areBlockCardPropsEqual } from "@/modules/survey/editor/lib/block-card-memo";
import { BLOCK_NAME_MAX_LENGTH } from "@/modules/survey/editor/lib/blocks";
import { getElementCodeIssues } from "@/modules/survey/editor/lib/element-codes";
import { setOptionHiddenById } from "@/modules/survey/editor/lib/option-hide-toggle";
import { getElementLock, isDateFormatLocked } from "@/modules/survey/editor/lib/published-lock";
import { formatTextWithSlashes } from "@/modules/survey/editor/lib/utils";
import { getIssueFieldKey, isInlineIssueField } from "@/modules/survey/editor/lib/validation-issues";
import { getElementIconMap, getTSurveyElementTypeEnumName } from "@/modules/survey/lib/elements";
import { Button } from "@/modules/ui/components/button";
import { FieldError } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/modules/ui/components/tabs";

/** A fresh object for every followed issue link: the card sees a new request, whatever else is unchanged. */
export interface TRevealRequest {
  readonly request: number;
}

interface BlockCardProps {
  localSurvey: TSurvey;
  /** The survey as last saved. The published lock is read from it, not from the working copy. */
  persistedSurvey: TSurvey;
  responseCount: number;
  /** The survey's quotas: a form field one of them tests cannot be deleted. */
  quotas: TSurveyQuota[];
  workspace: TWorkspaceWithoutCustomCss;
  block: TSurveyBlock;
  blockIdx: number;
  moveElement: (elementIdx: number, up: boolean) => void;
  updateElement: (elementIdx: number, updatedAttributes: Record<string, unknown>) => void;
  updateBlockName: (blockIdx: number, name: string) => void;
  updateBlockButtonLabel: (
    blockIndex: number,
    labelKey: "buttonLabel" | "backButtonLabel",
    labelValue: TI18nString | undefined
  ) => void;
  deleteElement: (elementIdx: number) => void;
  duplicateElement: (elementIdx: number) => void;
  activeElementId: string | null;
  setActiveElementId: (elementId: string | null) => void;
  lastElement: boolean;
  lastElementIndex: number;
  invalidElements?: string[];
  /** Set when an issue's link was followed: the card that owns the question opens, even if it was folded. */
  revealRequest?: TRevealRequest | null;
  addElement: (element: TSurveyElement, index?: number) => void;
  isFormbricksCloud: boolean;
  isCxMode: boolean;
  locale: TUserLocale;
  isStorageConfigured: boolean;
  isExternalUrlsAllowed: boolean;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  duplicateBlock: (blockId: string) => void;
  deleteBlock: (blockId: string) => void;
  moveBlock: (blockId: string, direction: "up" | "down") => void;
  addElementToBlock: (element: TSurveyElement, blockId: string, afterElementIdx: number) => void;
  moveElementToBlock?: (elementId: string, targetBlockId: string) => void;
  totalBlocks: number;
  // Read only by the memo comparator: the last-pressed/focused card re-renders on every survey change.
  isLastInteracted: boolean;
  onInteract: (blockId: string) => void;
}

/**
 * Following an issue's link opens the card it is in, even one the author folded by hand: nothing else about
 * the card changes then, so the request itself is what says "open now". Adjusted during render rather than
 * in an effect, so the field is mounted before the scroll looks for it.
 */
const useRevealOnRequest = (
  revealRequest: TRevealRequest | null | undefined,
  isBlockOpen: boolean,
  onReveal: () => void
) => {
  const [lastReveal, setLastReveal] = useState(revealRequest);
  if (lastReveal === revealRequest) return;
  setLastReveal(revealRequest);
  if (revealRequest && isBlockOpen) onReveal();
};

const BlockCardComponent = ({
  localSurvey,
  persistedSurvey,
  responseCount,
  quotas,
  workspace,
  block,
  blockIdx,
  moveElement,
  updateElement,
  updateBlockName,
  updateBlockButtonLabel,
  duplicateElement,
  deleteElement,
  activeElementId,
  setActiveElementId,
  lastElement,
  lastElementIndex,
  invalidElements,
  revealRequest,
  addElement,
  isFormbricksCloud,
  isCxMode,
  locale,
  isStorageConfigured,
  isExternalUrlsAllowed,
  setLocalSurvey,
  duplicateBlock,
  deleteBlock,
  moveBlock,
  addElementToBlock,
  moveElementToBlock,
  totalBlocks,
  onInteract,
}: Readonly<BlockCardProps>) => {
  const selectedLanguageCode = "default";

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
  });
  const { t } = useTranslation();
  const ELEMENTS_ICON_MAP = getElementIconMap(t);
  const issues = useEditorIssues();
  const { unlockedOptionTexts } = useOptionTextUnlocks();
  const blockNameIssue = issues.find((issue) => issue.targetId === block.id && issue.field === "name");
  const blockNameErrorId = `${block.id}-name-error`;

  // The question codes of the block, in order: the names an export and a webhook know its questions by.
  const blockCodes = block.elements
    .flatMap((element) => ("code" in element && element.code ? [element.code] : []))
    .join(", ");
  // Check if any element in this block is currently active
  const isBlockOpen = block.elements.some((element) => element.id === activeElementId);

  // Code problems come from the live survey, so a duplicate shows before the next save or publish.
  const codeIssues = getElementCodeIssues(localSurvey);
  const hasInvalidElement = block.elements.some(
    (element) => Boolean(invalidElements?.includes(element.id)) || codeIssues.has(element.id)
  );
  // The block's own id is only ever flagged for an empty name (elements use theirs). Logic rules are
  // flagged on the Flow tab, where they live since ENG-6929.
  const hasInvalidName = invalidElements?.includes(block.id) ?? false;
  const isBlockInvalid = hasInvalidElement || hasInvalidName;

  const [isBlockCollapsed, setIsBlockCollapsed] = useState(false);
  const [blockTab, setBlockTab] = useState("questions");
  // A question's show-if chip asks for that question's Settings tab; taken once the tabs have switched.
  const [questionSettingsRequest, setQuestionSettingsRequest] = useState<{
    elementId: string;
    request: number;
  } | null>(null);
  const clearQuestionSettingsRequest = useCallback(() => setQuestionSettingsRequest(null), []);

  // Questions live on the Questions tab, so a flagged one switches back to it: the
  // error is then visible, and the publish check's scroll finds the question's card (the Settings tab
  // unmounts it). Re-checked on every new invalidElements, a fresh array each validation pass, so a
  // second save switches back again even if the author reopened Settings while the error was still
  // there. Adjusted during render rather than in an effect, so the card is back before the scroll.
  const hasQuestionsTabIssue = hasInvalidElement;
  const [lastIssueCheck, setLastIssueCheck] = useState({ invalidElements, hasQuestionsTabIssue });
  if (
    lastIssueCheck.invalidElements !== invalidElements ||
    lastIssueCheck.hasQuestionsTabIssue !== hasQuestionsTabIssue
  ) {
    setLastIssueCheck({ invalidElements, hasQuestionsTabIssue });
    if (hasQuestionsTabIssue) setBlockTab("questions");
  }

  useRevealOnRequest(revealRequest, isBlockOpen, () => {
    setIsBlockCollapsed(false);
    setBlockTab("questions");
  });

  const nameInputRef = useRef<HTMLInputElement>(null);

  // Enter commits the rename by blurring, so the title reads as settled. There is nothing to flush:
  // the name is already in localSurvey and rides the editor's existing autosave.
  const handleNameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An IME (Japanese/Chinese/Korean) uses Enter to accept the highlighted candidate, so blurring
    // there would commit a half-typed name. The synthetic event doesn't carry isComposing; the
    // native one does.
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    nameInputRef.current?.blur();
  };

  const [elementsParent] = useAutoAnimate();

  const getElementHeadline = (
    element: TSurveyElement,
    languageCode: string
  ): (string | React.ReactElement)[] | string | undefined => {
    const headlineData = recallToHeadline(
      element.headline,
      localSurvey,
      true,
      languageCode,
      createReservedFieldLabeler(t)
    );
    const headlineText = headlineData[languageCode];
    if (headlineText) {
      return formatTextWithSlashes(getTextContent(headlineText ?? ""));
    }
    return getTSurveyElementTypeEnumName(element.type, t);
  };

  // Common props shared by all element forms
  const getCommonFormProps = (element: TSurveyElement, elementIdx: number) => ({
    localSurvey,
    element,
    elementIdx,
    updateElement,
    selectedLanguageCode,
    isInvalid: invalidElements ? invalidElements.includes(element.id) : false,
    locale,
    isStorageConfigured,
    isExternalUrlsAllowed,
    quotas,
    lock: getElementLock(persistedSurvey, element.id, unlockedOptionTexts),
    // The Hide quick action on options, rows and columns (ENG-6949). Read only by the forms with options.
    onSetOptionHidden: ((listKey, optionId, hidden) =>
      setLocalSurvey((survey) =>
        setOptionHiddenById(survey, element.id, listKey, optionId, hidden)
      )) satisfies TSetOptionHidden,
  });

  // Element form components mapped by type
  const elementFormMap = {
    [TSurveyElementTypeEnum.OpenText]: OpenElementForm,
    [TSurveyElementTypeEnum.FormFields]: FormFieldsElementForm,
    [TSurveyElementTypeEnum.MultipleChoiceSingle]: MultipleChoiceElementForm,
    [TSurveyElementTypeEnum.MultipleChoiceMulti]: MultipleChoiceElementForm,
    [TSurveyElementTypeEnum.NPS]: NPSElementForm,
    [TSurveyElementTypeEnum.CTA]: CTAElementForm,
    [TSurveyElementTypeEnum.Rating]: RatingElementForm,
    [TSurveyElementTypeEnum.CSAT]: CSATElementForm,
    [TSurveyElementTypeEnum.CES]: CESElementForm,
    [TSurveyElementTypeEnum.Consent]: ConsentElementForm,
    [TSurveyElementTypeEnum.Date]: DateElementForm,
    [TSurveyElementTypeEnum.PictureSelection]: PictureSelectionForm,
    [TSurveyElementTypeEnum.FileUpload]: FileUploadElementForm,
    [TSurveyElementTypeEnum.Signature]: SignatureElementForm,
    [TSurveyElementTypeEnum.Cal]: CalElementForm,
    [TSurveyElementTypeEnum.Matrix]: MatrixElementForm,
    [TSurveyElementTypeEnum.Address]: AddressElementForm,
    [TSurveyElementTypeEnum.Ranking]: RankingElementForm,
    [TSurveyElementTypeEnum.ContactInfo]: ContactInfoElementForm,
  };

  // Elements that need lastElement prop
  const elementsWithLastElement = new Set([
    TSurveyElementTypeEnum.OpenText,
    TSurveyElementTypeEnum.CTA,
    TSurveyElementTypeEnum.Rating,
    TSurveyElementTypeEnum.Cal,
    TSurveyElementTypeEnum.ContactInfo,
  ]);

  const renderElementForm = (element: TSurveyElement, elementIdx: number) => {
    const FormComponent = elementFormMap[element.type];
    if (!FormComponent) return null;

    const commonProps = getCommonFormProps(element, elementIdx);

    // Add lastElement for specific element types
    const additionalProps: Record<string, unknown> = {};
    if (elementsWithLastElement.has(element.type)) {
      additionalProps.lastElement = lastElement;
    }

    // @ts-expect-error - These props should cover everything
    return <FormComponent {...commonProps} {...additionalProps} />;
  };

  const style = {
    transition: transition ?? "transform 100ms ease",
    transform: CSS.Translate.toString(transform),
    zIndex: isDragging ? 10 : 1,
  };

  let blockSidebarColorClass = "";
  if (isBlockInvalid) {
    blockSidebarColorClass = "bg-red-400";
  } else {
    blockSidebarColorClass = isBlockOpen ? "bg-slate-700" : "bg-slate-400";
  }

  return (
    <div
      className={cn(
        isBlockOpen ? "shadow-lg" : "shadow-md",
        // scroll-mt clears the fixed tabs bar (h-12) when scrolled into view on validation errors
        "flex w-full scroll-mt-16 flex-row rounded-lg bg-white duration-300"
      )}
      ref={setNodeRef}
      style={style}
      id={block.id}
      // Capture phase, so presses inside menus portaled out of the card count too. The re-render this
      // triggers is flushed before the click that follows (and together with a menu opened by this
      // press), so those see fresh props; a handler running in this same pointerdown does not.
      onPointerDownCapture={() => onInteract(block.id)}
      onFocusCapture={() => onInteract(block.id)}>
      <div
        {...listeners}
        {...attributes}
        className={cn(
          // isBlockInvalid ? "bg-red-400" : isBlockOpen ? "bg-slate-700" : "bg-slate-400",
          blockSidebarColorClass,
          "top-0 w-10 rounded-l-lg p-2 text-center text-sm text-white hover:cursor-grab hover:bg-slate-600",
          "flex flex-col items-center justify-between gap-2"
        )}>
        <div className="mt-3 flex w-full items-center justify-center rounded-full bg-white p-1 text-xs font-medium text-slate-900">
          {blockIdx + 1}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          // Keeps the handle's bare look on the dark sidebar: white icon, no hover fill, no padding box.
          className="size-auto text-white opacity-0 group-hover:opacity-100 hover:cursor-move not-disabled:not-aria-disabled:hover:bg-transparent not-disabled:not-aria-disabled:hover:text-white"
          aria-label={t("workspace.surveys.edit.drag_to_reorder_block")}>
          <GripIcon className="size-4" />
        </Button>
      </div>
      <div className="min-w-0 flex-1 rounded-r-lg border border-slate-200">
        <Collapsible.Root
          open={!isBlockCollapsed}
          onOpenChange={() => setIsBlockCollapsed(!isBlockCollapsed)}
          className={cn(isBlockCollapsed ? "h-full" : "")}>
          <Collapsible.CollapsibleTrigger asChild>
            <div className="block h-full w-full cursor-pointer hover:bg-slate-100 has-[[data-show-if-chip]:hover]:bg-transparent">
              <div
                className="flex h-full items-center justify-between px-4 py-2"
                data-testid="block-card-header">
                <div className="flex min-w-0 items-center gap-2">
                  <div
                    className="group/name relative min-w-0"
                    data-issue-field={getIssueFieldKey(block.id, "name")}>
                    <Input
                      ref={nameInputRef}
                      // Controlled: an auto-generated name is resequenced in place by a reorder,
                      // and an uncontrolled field would keep showing the number it mounted with.
                      value={block.name}
                      placeholder={t("workspace.surveys.edit.block_name")}
                      aria-label={t("workspace.surveys.edit.block_name")}
                      maxLength={BLOCK_NAME_MAX_LENGTH}
                      isInvalid={hasInvalidName}
                      aria-describedby={blockNameIssue ? blockNameErrorId : undefined}
                      onChange={(e) => updateBlockName(blockIdx, e.target.value)}
                      onKeyDown={handleNameKeyDown}
                      // The whole header row is the collapse trigger, so a click meant for the
                      // field would fold the block instead of placing the caret.
                      onClick={(e) => e.stopPropagation()}
                      className={cn(
                        "-mx-2 h-6 w-full rounded-md border-transparent bg-transparent px-2 py-0",
                        // The placeholder is muted on purpose: a cleared name is an invalid state
                        // that must not look like a block still called something.
                        "text-sm font-semibold text-slate-900 placeholder:font-normal placeholder:text-slate-400",
                        // Wide enough to type a real title into without the box clipping the text,
                        // and capped so a long one can't crowd out the block menu.
                        "max-w-[34rem] min-w-[20rem]",
                        // Dashed hover/focus box, matching the other inline renames in the app
                        // (see workflow-page-title.tsx): slate while hovered, brand while editing.
                        "border border-dashed transition-colors",
                        "hover:border-slate-300 focus:border-brand-dark",
                        // While editing, the field lifts off the grey header so it reads as a text box.
                        "focus:bg-white",
                        // Same specificity means source order decides, and Tailwind emits hover
                        // last — without this the border drops to slate on a hovered focused field.
                        "focus:hover:border-brand-dark",
                        "focus:ring-0 focus:ring-offset-0 focus:outline-none"
                      )}
                    />
                    <PencilIcon
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1 right-2 size-3.5 text-slate-400 opacity-0 transition-opacity group-focus-within/name:opacity-0 group-hover/name:opacity-100"
                    />
                    <div className="flex min-w-0 items-center gap-2">
                      {blockNameIssue ? (
                        <p id={blockNameErrorId} className="flex items-center gap-1 text-xs text-error">
                          <AlertCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />
                          {blockNameIssue.message}
                        </p>
                      ) : (
                        <p className="shrink-0 text-xs text-slate-500">
                          {[t("common.count_questions", { count: block.elements.length }), blockCodes]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                      <ShowIfBadge
                        localSurvey={localSurvey}
                        target={{ type: "block", blockIdx }}
                        onOpen={() => {
                          setIsBlockCollapsed(false);
                          setBlockTab("settings");
                        }}
                      />
                    </div>
                  </div>
                </div>
                <div>
                  <BlockMenu
                    isFirstBlock={blockIdx === 0}
                    isLastBlock={blockIdx === totalBlocks - 1}
                    isOnlyBlock={totalBlocks === 1}
                    onDuplicate={() => duplicateBlock(block.id)}
                    onDelete={() => deleteBlock(block.id)}
                    onMoveUp={() => moveBlock(block.id, "up")}
                    onMoveDown={() => moveBlock(block.id, "down")}
                  />
                </div>
              </div>
            </div>
          </Collapsible.CollapsibleTrigger>

          <Collapsible.CollapsibleContent>
            <Tabs value={blockTab} onValueChange={setBlockTab} className="gap-0">
              <TabsList variant="underline" className="mx-4 mb-4 w-auto">
                <TabsTrigger value="questions" variant="underline" className="py-2">
                  {t("common.questions")}
                </TabsTrigger>
                <TabsTrigger value="settings" variant="underline" className="py-2">
                  {t("common.settings")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="questions">
                {/* Render each element in the block */}
                <div ref={elementsParent} className="flex flex-col gap-4 pb-4">
                  {block.elements.map((element, elementIndex) => {
                    // Calculate the actual element index in the flattened elements array
                    let elementIdx = 0;
                    for (let i = 0; i < blockIdx; i++) {
                      elementIdx += localSurvey.blocks[i].elements.length;
                    }
                    elementIdx += elementIndex;

                    const isOpen = activeElementId === element.id;
                    const elementIssues = issues.filter(
                      (issue) => issue.tab === "elements" && issue.targetId === element.id
                    );
                    // Problems about the whole question, or about a field that has no input of its own to sit next to.
                    const cardIssues = elementIssues.filter(
                      (issue) => issue.level === "question" || !isInlineIssueField(issue.field)
                    );

                    return (
                      <div
                        key={element.id}
                        id={element.id}
                        className={cn(
                          "mx-4 scroll-mt-16 rounded-lg border",
                          isOpen ? "border-slate-400" : "border-slate-200"
                        )}>
                        <Collapsible.Root
                          open={isOpen}
                          onOpenChange={() => {
                            if (activeElementId !== element.id) {
                              setActiveElementId(element.id);
                            } else {
                              setActiveElementId(null);
                            }
                          }}
                          className="w-full">
                          <Collapsible.CollapsibleTrigger
                            asChild
                            className={cn(
                              isOpen ? "rounded-t-lg bg-slate-50" : "rounded-lg",
                              "flex w-full cursor-pointer justify-between gap-4 p-4 hover:bg-slate-50"
                            )}
                            aria-label={t("workspace.surveys.edit.toggle_question_details")}>
                            {/* min-w-0 down to the summary line, so a long show-if chip there is cut
                              short instead of widening the card past the editor column. */}
                            <div className="min-w-0">
                              <div className="flex min-w-0 grow">
                                <div className="flex min-w-0 grow items-center gap-3" dir="auto">
                                  <div className="flex items-center text-slate-600">
                                    {ELEMENTS_ICON_MAP[element.type]}
                                  </div>
                                  <div className="flex min-w-0 grow flex-col justify-center">
                                    <h3 className="flex items-center gap-2 text-sm font-semibold">
                                      {getElementHeadline(element, selectedLanguageCode)}
                                      {codeIssues.has(element.id) && (
                                        <>
                                          <span
                                            aria-hidden="true"
                                            className="size-2 shrink-0 rounded-full bg-red-500"
                                          />
                                          <span className="sr-only">
                                            {t("workspace.surveys.edit.code_needs_attention")}
                                          </span>
                                        </>
                                      )}
                                    </h3>
                                    <div className="mt-1 flex min-w-0 items-center gap-2">
                                      {element.type !== TSurveyElementTypeEnum.CTA && (
                                        <p className="shrink-0 truncate text-xs text-slate-500">
                                          {[
                                            element?.required
                                              ? t("workspace.surveys.edit.required")
                                              : t("workspace.surveys.edit.optional"),
                                            "code" in element ? element.code : undefined,
                                          ]
                                            .filter(Boolean)
                                            .join(" · ")}
                                        </p>
                                      )}
                                      <ShowIfBadge
                                        localSurvey={localSurvey}
                                        target={{ type: "element", blockIdx, elementIdx: elementIndex }}
                                        onOpen={() => {
                                          setActiveElementId(element.id);
                                          setQuestionSettingsRequest((previous) => ({
                                            elementId: element.id,
                                            request: (previous?.request ?? 0) + 1,
                                          }));
                                        }}
                                      />
                                      {!isOpen && elementIssues.length > 0 && (
                                        <p className="flex shrink-0 items-center gap-1 text-xs text-error">
                                          <AlertCircleIcon aria-hidden="true" className="size-3.5 shrink-0" />
                                          {t("workspace.surveys.edit.issue_card_errors", {
                                            count: elementIssues.length,
                                          })}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-x-2">
                                <EditorCardMenu
                                  survey={localSurvey}
                                  isTypeLocked={
                                    getElementLock(persistedSurvey, element.id, unlockedOptionTexts)
                                      .isTypeLocked
                                  }
                                  cardIdx={elementIdx}
                                  lastCard={lastElement && elementIndex === lastElementIndex}
                                  blockId={block.id}
                                  elementIdx={elementIndex}
                                  duplicateCard={duplicateElement}
                                  deleteCard={deleteElement}
                                  moveCard={moveElement}
                                  card={{
                                    ...element,
                                    logic: block.logic,
                                    buttonLabel: block.buttonLabel,
                                    backButtonLabel: block.backButtonLabel,
                                  }}
                                  workspace={workspace}
                                  updateCard={updateElement}
                                  addElementCard={addElement}
                                  addCardToBlock={addElementToBlock}
                                  moveElementToBlock={moveElementToBlock}
                                  cardType="element"
                                  isCxMode={isCxMode}
                                  quotas={quotas}
                                />
                              </div>
                            </div>
                          </Collapsible.CollapsibleTrigger>
                          <Collapsible.CollapsibleContent
                            className={`flex flex-col px-4 ${isOpen && "pb-4"}`}>
                            {cardIssues.map((issue) => (
                              <FieldError
                                key={issue.key}
                                id={`${element.id}-${issue.field ?? "question"}-error`}
                                message={issue.message}
                                className="pt-2"
                              />
                            ))}
                            <QuestionTabs
                              content={renderElementForm(element, elementIdx)}
                              hasSettingsIssue={codeIssues.has(element.id)}
                              settingsRequest={
                                questionSettingsRequest?.elementId === element.id
                                  ? questionSettingsRequest.request
                                  : 0
                              }
                              onSettingsRequestHandled={clearQuestionSettingsRequest}
                              settings={
                                <AdvancedSettings
                                  // TODO -- We should remove this when we can confirm that everything works fine with the survey editor, not changing this right now in this file because it would require changing the element type to the respective element type in all the element forms.
                                  element={element}
                                  elementIdx={elementIdx}
                                  localSurvey={localSurvey}
                                  lock={getElementLock(persistedSurvey, element.id, unlockedOptionTexts)}
                                  updateElement={updateElement}
                                  workspace={workspace}
                                  isFormbricksCloud={isFormbricksCloud}
                                  isDateFormatLocked={isDateFormatLocked(
                                    persistedSurvey,
                                    element.id,
                                    responseCount
                                  )}
                                  showIfSettings={
                                    <QuestionShowIfSettings
                                      localSurvey={localSurvey}
                                      setLocalSurvey={setLocalSurvey}
                                      blockIdx={blockIdx}
                                      elementIdx={elementIndex}
                                    />
                                  }
                                />
                              }
                            />
                          </Collapsible.CollapsibleContent>
                        </Collapsible.Root>
                      </div>
                    );
                  })}
                </div>
                <hr className="mb-4 border-dashed border-slate-200" />
                {/* Add Element to Block button */}

                <div className="p-4 pt-0">
                  <AddElementToBlockButton
                    localSurvey={localSurvey}
                    setLocalSurvey={setLocalSurvey}
                    setActiveElementId={setActiveElementId}
                    block={block}
                    workspace={workspace}
                    isCxMode={isCxMode}
                  />
                </div>
              </TabsContent>
              <TabsContent value="settings">
                {/* Block Settings */}
                <div className="px-4 pb-4">
                  <BlockSettings
                    localSurvey={localSurvey}
                    block={block}
                    blockIndex={blockIdx}
                    selectedLanguageCode={selectedLanguageCode}
                    updateBlockButtonLabel={updateBlockButtonLabel}
                    locale={locale}
                    isStorageConfigured={isStorageConfigured}
                    isLastBlock={blockIdx === totalBlocks - 1}
                    setLocalSurvey={setLocalSurvey}
                  />
                </div>
              </TabsContent>
            </Tabs>
          </Collapsible.CollapsibleContent>
        </Collapsible.Root>
      </div>
    </div>
  );
};

// Skips re-rendering blocks the current edit cannot affect; see block-card-memo.ts for the rules.
export const BlockCard = memo(BlockCardComponent, areBlockCardPropsEqual);
