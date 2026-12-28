"use client";

import { useAutoAnimate } from "@formkit/auto-animate/react";
import { ImagePlusIcon, TrashIcon } from "lucide-react";
import { type Dispatch, type SetStateAction, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type TI18nString } from "@formbricks/types/i18n";
import { IMAGE_FILE_EXTENSIONS } from "@formbricks/types/storage";
import {
  TSurveyElement,
  TSurveyElementChoice,
  TSurveyElementTypeEnum,
} from "@formbricks/types/surveys/elements";
import {
  TSurvey,
  TSurveyEndScreenCard,
  TSurveyRedirectUrlCard,
  TSurveyWelcomeCard,
} from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { cn } from "@/lib/cn";
import { createI18nString, extractLanguageCodes } from "@/lib/i18n/utils";
import { ElementTextInput } from "@/modules/survey/components/element-form-input/components/element-text-input";
import { ImageAltTextButton } from "@/modules/survey/components/element-form-input/components/image-alt-text-button";
import { useFieldIssue } from "@/modules/survey/editor/components/editor-issues-context";
import { getIssueFieldKey, toIssueFieldKey } from "@/modules/survey/editor/lib/validation-issues";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { LocalizedEditor } from "@/modules/survey/multi-language-surveys/components/localized-editor";
import { Button } from "@/modules/ui/components/button";
import { FieldError } from "@/modules/ui/components/field-error";
import { FileInput } from "@/modules/ui/components/file-input";
import { Label } from "@/modules/ui/components/label";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import {
  determineImageUploaderVisibility,
  getChoiceLabel,
  getEndingCardText,
  getImageUploaderToggleLabel,
  getIndex,
  getMatrixLabel,
  getWelcomeCardText,
  isRequiredToggleDisabled,
  isValueIncomplete,
} from "./utils";

interface ElementFormInputProps {
  readonly id: string;
  readonly value: TI18nString | undefined;
  readonly localSurvey: TSurvey;
  readonly elementIdx: number;
  /** The id the problem was reported against, when it is not the question at `elementIdx` (a block's own field). */
  readonly issueTargetId?: string;
  readonly updateElement?: (elementIdx: number, data: Partial<TSurveyElement>) => void;
  readonly updateSurvey?: (
    data: Partial<TSurveyEndScreenCard> | Partial<TSurveyRedirectUrlCard> | Partial<TSurveyWelcomeCard>
  ) => void;
  readonly updateChoice?: (choiceIdx: number, data: Partial<TSurveyElementChoice>) => void;
  readonly updateMatrixLabel?: (index: number, type: "row" | "column", matrixLabel: TI18nString) => void;
  readonly isInvalid: boolean;
  readonly selectedLanguageCode?: string;
  readonly label: string;
  /** Names the one-line input for assistive technology when it has no visible `label`. */
  readonly ariaLabel?: string;
  readonly maxLength?: number;
  readonly placeholder?: string;
  readonly onBlur?: React.FocusEventHandler<HTMLInputElement>;
  readonly className?: string;
  /** One-line inputs only: shows the error under the input instead of above it. */
  readonly isErrorBelow?: boolean;
  readonly locale: TUserLocale;
  readonly onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  readonly isStorageConfigured: boolean;
  /** Focus the field's editor when it mounts; see `Editor`. */
  readonly focusOnMount?: boolean;
  readonly firstRender?: boolean;
  readonly setFirstRender?: Dispatch<SetStateAction<boolean>>;
  readonly isExternalUrlsAllowed?: boolean;
  /** Read-only, e.g. option text on a published survey. */
  readonly disabled?: boolean;
  /** Overrides the default spacing around the label, e.g. `mt-0` when the input starts a panel. */
  readonly labelClassName?: string;
}

export const ElementFormInput = ({
  id,
  value,
  localSurvey,
  elementIdx,
  issueTargetId,
  updateElement,
  updateSurvey,
  updateChoice,
  updateMatrixLabel,
  isInvalid,
  label,
  ariaLabel,
  selectedLanguageCode = "default",
  maxLength,
  placeholder,
  onBlur,
  className,
  isErrorBelow,
  locale,
  onKeyDown,
  isStorageConfigured,
  focusOnMount,
  firstRender: externalFirstRender,
  setFirstRender: externalSetFirstRender,
  isExternalUrlsAllowed,
  disabled = false,
  labelClassName,
}: ElementFormInputProps) => {
  const { t } = useTranslation();
  const defaultLanguageCode =
    localSurvey.languages.filter((lang) => lang.default)[0]?.language.code ?? "default";
  const usedLanguageCode = selectedLanguageCode === defaultLanguageCode ? "default" : selectedLanguageCode;

  const elements = useMemo(() => getElementsFromBlocks(localSurvey.blocks), [localSurvey.blocks]);

  const currentElement: TSurveyElement = elements[elementIdx];
  const isChoice = id.includes("choice");
  const isMatrixLabelRow = id.includes("row");
  const isMatrixLabelColumn = id.includes("column");
  const inputId = useMemo(() => {
    return isChoice || isMatrixLabelColumn || isMatrixLabelRow ? id.split("-")[0] : id;
  }, [id, isChoice, isMatrixLabelColumn, isMatrixLabelRow]);

  const isEndingCard = elementIdx >= elements.length;
  const isWelcomeCard = elementIdx === -1;
  const index = getIndex(id, isChoice || isMatrixLabelColumn || isMatrixLabelRow);

  const elementId = useMemo(() => {
    if (isWelcomeCard) return "start";
    if (isEndingCard) return localSurvey.endings[elementIdx - elements.length].id;
    return currentElement.id;
  }, [isWelcomeCard, isEndingCard, currentElement?.id, elementIdx, elements.length, localSurvey.endings]);
  const endingCard = localSurvey.endings.find((ending) => ending.id === elementId);

  // The problem the last save attempt found on this very field, shown next to it.
  const issueField = toIssueFieldKey(id);
  const issueTarget = issueTargetId ?? elementId;
  const fieldIssue = useFieldIssue(issueTarget, issueField);
  const errorId = `${issueTarget}-${issueField}-error`;
  const issueFieldAttribute = getIssueFieldKey(issueTarget, issueField);

  const surveyLanguageCodes = useMemo(
    () => extractLanguageCodes(localSurvey.languages),
    [localSurvey.languages]
  );

  const elementText = useMemo((): TI18nString => {
    if (isChoice && typeof index === "number") {
      return getChoiceLabel(currentElement, index, surveyLanguageCodes);
    }

    if (isWelcomeCard) {
      return getWelcomeCardText(localSurvey, id, surveyLanguageCodes);
    }

    if (isEndingCard) {
      return getEndingCardText(localSurvey, elements, id, surveyLanguageCodes, elementIdx);
    }

    if ((isMatrixLabelColumn || isMatrixLabelRow) && typeof index === "number") {
      return getMatrixLabel(currentElement, index, surveyLanguageCodes, isMatrixLabelRow ? "row" : "column");
    }

    // For block-level properties (buttonLabel, backButtonLabel) or when value is explicitly provided,
    // use the value prop directly instead of looking up on currentElement
    if (value && typeof value === "object" && "default" in value) {
      return value;
    }

    return (
      (currentElement &&
        (id.includes(".")
          ? // Handle nested properties
            (
              currentElement[id.split(".")[0] as keyof TSurveyElement] as
                | Record<string, TI18nString>
                | undefined
            )?.[id.split(".")[1]]
          : // Original behavior
            (currentElement[id as keyof TSurveyElement] as TI18nString))) ??
      createI18nString("", surveyLanguageCodes)
    );
  }, [
    id,
    index,
    isChoice,
    isEndingCard,
    isMatrixLabelColumn,
    isMatrixLabelRow,
    isWelcomeCard,
    localSurvey,
    currentElement,
    elementIdx,
    elements,
    surveyLanguageCodes,
    value,
  ]);

  const [showImageUploader, setShowImageUploader] = useState<boolean>(
    determineImageUploaderVisibility(elementIdx, elements) ||
      (endingCard?.type === "endScreen" && Boolean(endingCard.imageUrl ?? endingCard.videoUrl))
  );
  const imageUploaderToggleLabel = getImageUploaderToggleLabel(showImageUploader, t);

  const createUpdatedText = useCallback(
    (updatedText: string): TI18nString => {
      return {
        ...elementText,
        [usedLanguageCode]: updatedText,
      };
    },
    [elementText, usedLanguageCode]
  );

  const updateChoiceDetails = useCallback(
    (translatedText: TI18nString) => {
      if (updateChoice && typeof index === "number") {
        updateChoice(index, { label: translatedText });
      }
    },
    [index, updateChoice]
  );

  const updateSurveyDetails = useCallback(
    (translatedText: TI18nString) => {
      if (updateSurvey) {
        updateSurvey({ [id]: translatedText });
      }
    },
    [id, updateSurvey]
  );

  const updateMatrixLabelDetails = useCallback(
    (translatedText: TI18nString) => {
      if (updateMatrixLabel && typeof index === "number") {
        updateMatrixLabel(index, isMatrixLabelRow ? "row" : "column", translatedText);
      }
    },
    [index, isMatrixLabelRow, updateMatrixLabel]
  );

  const updateElementDetails = useCallback(
    (translatedText: TI18nString) => {
      if (updateElement) {
        // Handle nested properties if id contains a dot
        if (id.includes(".")) {
          const [parent, child] = id.split(".");
          updateElement(elementIdx, {
            [parent]: {
              ...((currentElement as Record<string, unknown>)[parent] as Record<string, unknown>),
              [child]: translatedText,
            },
          });
        } else {
          // Original behavior for non-nested properties
          updateElement(elementIdx, { [id]: translatedText });
        }
      }
    },
    [id, elementIdx, updateElement, currentElement]
  );

  const handleUpdate = useCallback(
    (updatedText: string) => {
      const translatedText = createUpdatedText(updatedText);

      if (isChoice) {
        updateChoiceDetails(translatedText);
      } else if (isEndingCard || isWelcomeCard) {
        updateSurveyDetails(translatedText);
      } else if (isMatrixLabelRow || isMatrixLabelColumn) {
        updateMatrixLabelDetails(translatedText);
      } else {
        updateElementDetails(translatedText);
      }
    },
    [
      createUpdatedText,
      isChoice,
      isEndingCard,
      isMatrixLabelColumn,
      isMatrixLabelRow,
      isWelcomeCard,
      updateChoiceDetails,
      updateMatrixLabelDetails,
      updateElementDetails,
      updateSurveyDetails,
    ]
  );

  const getFileUrl = (): string | undefined => {
    if (isWelcomeCard) return localSurvey.welcomeCard.fileUrl;
    if (isEndingCard) {
      return endingCard?.type === "endScreen" ? endingCard.imageUrl : undefined;
    }
    return currentElement.imageUrl;
  };

  const getImageAltText = (): TI18nString | undefined => {
    if (isEndingCard) return endingCard?.type === "endScreen" ? endingCard.imageAltText : undefined;
    return isWelcomeCard ? undefined : currentElement.imageAltText;
  };

  const getVideoUrl = (): string | undefined => {
    if (isWelcomeCard) return localSurvey.welcomeCard.videoUrl;
    if (isEndingCard) {
      return endingCard?.type === "endScreen" ? endingCard.videoUrl : undefined;
    }
    return currentElement.videoUrl;
  };

  const [animationParent] = useAutoAnimate();
  const [internalFirstRender, setInternalFirstRender] = useState(true);
  const suppressEditorUpdatesRef = useRef(false);

  // Use external firstRender state if provided, otherwise use internal state
  const firstRender = externalFirstRender ?? internalFirstRender;
  const setFirstRender = externalSetFirstRender ?? setInternalFirstRender;

  const renderRemoveDescriptionButton = () => {
    if (id === "subheader") {
      return !!currentElement?.subheader || (endingCard?.type === "endScreen" && !!endingCard?.subheader);
    }

    return false;
  };

  const useRichTextEditor = id === "headline" || id === "subheader" || id === "html";

  // For rich text editor fields, we need either updateElement or updateSurvey
  if (useRichTextEditor && !updateElement && !updateSurvey) {
    throw new Error("Either updateElement or updateSurvey must be provided");
  }

  if (useRichTextEditor) {
    return (
      <div className="w-full" data-issue-field={issueFieldAttribute}>
        {label && (
          <div className={cn("mt-3 mb-2 flex items-center justify-between", labelClassName)}>
            <Label htmlFor={id}>{label}</Label>
            {/* A Form fields question has no Required of its own: it follows from its fields. */}
            {id === "headline" &&
              currentElement &&
              currentElement.type !== TSurveyElementTypeEnum.FormFields &&
              updateElement && (
                <div className="flex items-center gap-x-2">
                  <Label htmlFor="required-toggle" className="text-sm">
                    {t("workspace.surveys.edit.required")}
                  </Label>
                  <Switch
                    id="required-toggle"
                    checked={currentElement.required}
                    disabled={isRequiredToggleDisabled(currentElement)}
                    onCheckedChange={(checked) => {
                      updateElement(elementIdx, { required: checked });
                    }}
                  />
                </div>
              )}
          </div>
        )}
        <FieldError id={errorId} message={fieldIssue?.message} />
        <div className="flex flex-col gap-4" ref={animationParent}>
          {showImageUploader && id === "headline" && (
            <FileInput
              id="element-image"
              allowedFileExtensions={[...IMAGE_FILE_EXTENSIONS]}
              workspaceId={localSurvey.workspaceId}
              onFileUpload={(url: string[] | undefined, fileType: "image" | "video") => {
                if (url) {
                  // Alt text describes one specific image, so it goes when that image is replaced or removed.
                  const keepsImage = fileType === "image" && url[0] === getFileUrl();
                  const update =
                    fileType === "video"
                      ? { videoUrl: url[0], imageUrl: undefined, imageAltText: undefined }
                      : {
                          imageUrl: url[0],
                          videoUrl: undefined,
                          ...(keepsImage ? {} : { imageAltText: undefined }),
                        };
                  if ((isWelcomeCard || isEndingCard) && updateSurvey) {
                    updateSurvey(update);
                  } else if (updateElement) {
                    updateElement(elementIdx, update);
                  }
                }
              }}
              fileUrl={getFileUrl()}
              videoUrl={getVideoUrl()}
              isVideoAllowed={true}
              maxSizeInMB={5}
              isStorageConfigured={isStorageConfigured}
              renderImageAction={
                isWelcomeCard
                  ? undefined
                  : () => (
                      <ImageAltTextButton
                        label={t("workspace.surveys.edit.image_alt_text")}
                        hasAltText={Boolean(getImageAltText()?.default?.trim())}
                        isInvalid={isValueIncomplete(
                          "imageAltText",
                          isInvalid,
                          surveyLanguageCodes,
                          getImageAltText()
                        )}>
                        <ElementFormInput
                          id="imageAltText"
                          value={getImageAltText()}
                          localSurvey={localSurvey}
                          elementIdx={elementIdx}
                          updateElement={updateElement}
                          updateSurvey={updateSurvey}
                          isInvalid={isInvalid}
                          selectedLanguageCode={selectedLanguageCode}
                          label={t("workspace.surveys.edit.image_alt_text")}
                          placeholder={t("workspace.surveys.edit.image_alt_text_placeholder")}
                          locale={locale}
                          isStorageConfigured={isStorageConfigured}
                        />
                      </ImageAltTextButton>
                    )
              }
            />
          )}

          <div className="flex w-full items-start gap-2">
            <div className="flex-1">
              <LocalizedEditor
                key={`${elementId}-${id}-${selectedLanguageCode}`}
                id={id}
                value={value}
                localSurvey={localSurvey}
                elementIdx={elementIdx}
                isInvalid={Boolean(fieldIssue)}
                errorId={errorId}
                updateElement={updateElement}
                updateCard={updateSurvey}
                selectedLanguageCode={selectedLanguageCode}
                firstRender={firstRender}
                setFirstRender={setFirstRender}
                locale={locale}
                elementId={elementId}
                isCard={isWelcomeCard || isEndingCard}
                focusOnMount={focusOnMount}
                isExternalUrlsAllowed={isExternalUrlsAllowed}
                suppressUpdates={() => suppressEditorUpdatesRef.current}
              />
            </div>

            {id === "headline" && !isWelcomeCard && (
              <TooltipRenderer tooltipContent={imageUploaderToggleLabel}>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={imageUploaderToggleLabel}
                  aria-expanded={showImageUploader}
                  data-testid="toggle-image-uploader-button"
                  onClick={(e) => {
                    e.preventDefault();
                    setShowImageUploader((prev) => !prev);
                  }}>
                  <ImagePlusIcon />
                </Button>
              </TooltipRenderer>
            )}

            {id === "subheader" && renderRemoveDescriptionButton() && (
              <TooltipRenderer tooltipContent={t("workspace.surveys.edit.remove_description")}>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={t("workspace.surveys.edit.remove_description")}
                  onClick={(e) => {
                    e.preventDefault();

                    // Suppress Editor updates BEFORE calling updateElement to prevent race condition
                    // Use ref for immediate synchronous access
                    if (id === "subheader") {
                      suppressEditorUpdatesRef.current = true;
                    }

                    if (updateSurvey) {
                      updateSurvey({ subheader: undefined });
                    }

                    if (updateElement) {
                      updateElement(elementIdx, { subheader: undefined });
                    }

                    // Re-enable updates after a short delay to allow state to update
                    if (id === "subheader") {
                      setTimeout(() => {
                        suppressEditorUpdatesRef.current = false;
                      }, 100);
                    }
                  }}>
                  <TrashIcon />
                </Button>
              </TooltipRenderer>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <ElementTextInput
      id={id}
      value={value}
      inputId={inputId}
      elementText={elementText}
      onUpdate={handleUpdate}
      localSurvey={localSurvey}
      elementId={elementId}
      usedLanguageCode={usedLanguageCode}
      surveyLanguageCodes={surveyLanguageCodes}
      isInvalid={isInvalid}
      fieldIssue={fieldIssue}
      errorId={errorId}
      issueFieldAttribute={issueFieldAttribute}
      label={label}
      ariaLabel={ariaLabel}
      labelClassName={labelClassName}
      placeholder={placeholder}
      maxLength={maxLength}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className={className}
      isErrorBelow={isErrorBelow}
      disabled={disabled}
    />
  );
};
ElementFormInput.displayName = "ElementFormInput";
