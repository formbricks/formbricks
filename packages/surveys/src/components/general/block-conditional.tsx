import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type TJsFileUploadParams } from "@formbricks/types/js";
import { type TResponseChoiceIds, type TResponseData, type TResponseTtc } from "@formbricks/types/responses";
import { type TUploadFileConfig } from "@formbricks/types/storage";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { TValidationErrorMap } from "@formbricks/types/surveys/validation-rules";
import { BackButton } from "@/components/buttons/back-button";
import { SubmitButton } from "@/components/buttons/submit-button";
import { ElementConditional } from "@/components/general/element-conditional";
import { ScrollableContainer } from "@/components/wrappers/scrollable-container";
import {
  getAutoProgressElement,
  shouldHideSubmitButtonForAutoProgress,
  shouldTriggerAutoProgress,
} from "@/lib/auto-progress";
import { type SubmitContributor, answersForValidation, createBlockSubmitRunner } from "@/lib/block-submit";
import { getLocalizedValue } from "@/lib/i18n";
import { getBlockPrefill } from "@/lib/prefill";
import { getRevealedElementIds } from "@/lib/revealed-elements";
import { type SignatureDraftStore } from "@/lib/signature-answer";
import { cn } from "@/lib/utils";
import {
  getFirstErrorMessage,
  getFormFieldErrorMessages,
  getUnchangedFieldErrors,
  validateBlockResponses,
} from "@/lib/validation/evaluator";
import { focusFirstControl, validateElementForm } from "./block-dom";

const AUTO_PROGRESS_SUBMIT_DELAY_MS = 350;

interface BlockConditionalProps {
  block: TSurveyBlock;
  value: TResponseData;
  onChange: (responseData: TResponseData, choiceIds?: TResponseChoiceIds) => void;
  choiceIds?: TResponseChoiceIds;
  onSubmit: (data: TResponseData, ttc: TResponseTtc) => void;
  onBack: () => void;
  onFileUpload: (file: TJsFileUploadParams["file"], config?: TUploadFileConfig) => Promise<string>;
  isFirstBlock: boolean;
  isLastBlock: boolean;
  languageCode: string;
  prefilledResponseData?: TResponseData;
  skipPrefilled?: boolean;
  ttc: TResponseTtc;
  setTtc: (ttc: TResponseTtc) => void;
  surveyId: string;
  autoFocusEnabled: boolean;
  /**
   * Move focus to the block's first interactive control when the card appears.
   * True for user-initiated navigation (Next/Back/auto-progress) on any survey,
   * and for the initial card when autofocus is allowed (not an embedded widget).
   */
  shouldFocusOnMount: boolean;
  isBackButtonHidden: boolean;
  isAutoProgressingEnabled: boolean;
  onOpenExternalURL?: (url: string) => void | Promise<void>;
  dir?: "ltr" | "rtl" | "auto";
  fullSizeCards: boolean;
  isCardless?: boolean;
  surveyLanguages: TSurveyLanguage[];
  /**
   * The elements show-if leaves on this page (ENG-6931), re-evaluated by the survey as answers change.
   * Hidden elements are not rendered, validated or submitted. Absent means every element is shown.
   */
  visibleElementIds?: string[];
  /** The survey's in-memory Signature drawings, so a drawing survives leaving this card and coming back. */
  signatureDrafts: SignatureDraftStore;
}

export function BlockConditional({
  block,
  value,
  onChange,
  choiceIds,
  onSubmit,
  onBack,
  isFirstBlock,
  isLastBlock,
  languageCode,
  prefilledResponseData,
  skipPrefilled,
  ttc,
  setTtc,
  surveyId,
  onFileUpload,
  autoFocusEnabled,
  shouldFocusOnMount,
  isBackButtonHidden,
  isAutoProgressingEnabled,
  onOpenExternalURL,
  dir,
  fullSizeCards,
  isCardless = false,
  surveyLanguages,
  visibleElementIds,
  signatureDrafts,
}: Readonly<BlockConditionalProps>) {
  // What the page shows. Auto-progress and `skipPrefilled` still read `block.elements`: a block with a
  // follow-up hidden for now must not auto-submit on the answer that would reveal it.
  const elements = visibleElementIds
    ? block.elements.filter((element) => visibleElementIds.includes(element.id))
    : block.elements;
  // Track the current element being filled (for TTC tracking)
  const [currentElementId, setCurrentElementId] = useState(elements[0]?.id);

  // State to store validation errors from centralized validation
  const [elementErrors, setElementErrors] = useState<TValidationErrorMap>({});

  // Refs to store form elements for each element so we can trigger their validation
  const elementFormRefs = useRef<Map<string, HTMLFormElement>>(new Map());

  // Ref to collect TTC values synchronously (state updates are async)
  const ttcCollectorRef = useRef<TResponseTtc>({});
  const autoProgressingInFlightRef = useRef(false);
  // Mirrors the ref for rendering: Next stays hidden while a pick is submitting.
  const [isAutoProgressing, setIsAutoProgressing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // A follow-up an answer on this page just revealed is scrolled into view (ENG-6931), above the
  // card's scroll-down button (the container's scroll padding), instead of appearing under it.
  const shownElementIdsRef = useRef<string[] | null>(null);
  const shownElementIdsKey = elements.map((element) => element.id).join("|");
  useEffect(() => {
    const shownIds = shownElementIdsKey === "" ? [] : shownElementIdsKey.split("|");
    const revealed = getRevealedElementIds(shownElementIdsRef.current, shownIds);
    shownElementIdsRef.current = shownIds;
    const lastRevealed = revealed.at(-1);
    if (lastRevealed === undefined) return;
    requestAnimationFrame(() => {
      elementFormRefs.current.get(lastRevealed)?.scrollIntoView({ block: "nearest" });
    });
  }, [shownElementIdsKey]);
  // Elements that produce their answer on Next (the Signature uploads its image then), and the guard
  // that keeps a second press from starting a second upload while the first is still running.
  const submitContributorsRef = useRef(new Map<string, SubmitContributor>());
  const registerSubmitContributor = useCallback(
    (elementId: string, contributor: SubmitContributor | null) => {
      if (contributor) submitContributorsRef.current.set(elementId, contributor);
      else submitContributorsRef.current.delete(elementId);
    },
    []
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  // Keep the handler from the visit that started the upload. Reading the latest handler could submit
  // these old answers after the respondent leaves and returns to the same block.
  const pendingSubmitRef = useRef(onSubmit);
  const pendingTtcRef = useRef<TResponseTtc>({});
  const refocusSubmitRef = useRef(false);
  const [submitRunner] = useState(() =>
    createBlockSubmitRunner({
      getContributors: () => submitContributorsRef.current,
      onSubmit: (answers) => {
        pendingSubmitRef.current(answers, pendingTtcRef.current);
      },
      onFailure: (failedElementId) => {
        // The Next button is locked while the upload runs; once it is free again it takes focus back,
        // so a keyboard or screen-reader user is not left on <body>.
        refocusSubmitRef.current = true;
        const form = elementFormRefs.current.get(failedElementId);
        const scrollTarget = form?.querySelector("[data-element-input]") ?? form;
        scrollTarget?.scrollIntoView({ behavior: "smooth", block: "center" });
      },
      onBusyChange: setIsSubmitting,
      isMounted: () => isMountedRef.current,
      onError: (error) => {
        console.error("[Formbricks] Submitting the card failed", error);
      },
    })
  );
  useEffect(() => {
    if (isSubmitting || !refocusSubmitRef.current) return;
    refocusSubmitRef.current = false;
    containerRef.current
      ?.querySelector<HTMLElement>('[data-fb-part="button-primary"]')
      ?.focus({ preventScroll: true });
  }, [isSubmitting]);

  // Screen-reader/keyboard users continue right where they act: when the card
  // appears after user navigation (or on an autofocus-allowed initial render),
  // focus its first control instead of dropping focus to the body, which made
  // VoiceOver re-announce the whole survey dialog on every card change.
  useLayoutEffect(() => {
    if (!shouldFocusOnMount) return undefined;

    // Defer so the card's content (and any card transition) has rendered.
    let animationFrameId: number | undefined;
    const timeoutId = setTimeout(() => {
      animationFrameId = requestAnimationFrame(() => {
        const container = containerRef.current;
        // The respondent may already have chosen a control while this callback was pending.
        if (container && !container.contains(document.activeElement)) focusFirstControl(container);
      });
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      if (animationFrameId !== undefined) cancelAnimationFrame(animationFrameId);
    };
  }, [shouldFocusOnMount]);
  const autoProgressElement = getAutoProgressElement(block.elements, isAutoProgressingEnabled);
  const shouldHideSubmitButton = shouldHideSubmitButtonForAutoProgress(
    block.elements,
    isAutoProgressingEnabled,
    value,
    isAutoProgressing
  );

  // Handle change for an individual element
  const handleElementChange = (
    elementId: string,
    responseData: TResponseData,
    changedChoiceIds?: TResponseChoiceIds
  ) => {
    // If user moved to a different element, we should track it
    if (elementId !== currentElementId) {
      setCurrentElementId(elementId);
    }
    // Clear error for this element when user makes a change; a form keeps the errors of its other fields
    if (elementErrors[elementId]) {
      setElementErrors((prev: TValidationErrorMap) => {
        const updated = { ...prev };
        delete updated[elementId];
        const remaining = getUnchangedFieldErrors(prev[elementId], value[elementId], responseData[elementId]);
        if (remaining.length > 0) updated[elementId] = remaining;
        return updated;
      });
    }
    const mergedValue = { ...value, ...responseData };
    const blockResponses = elements.reduce<TResponseData>((acc, element) => {
      const elementValue = mergedValue[element.id];
      if (elementValue !== undefined) {
        acc[element.id] = elementValue;
      }
      return acc;
    }, {});

    // Pass up only this element's change; `Survey` merges it into the latest answers. Sending
    // `mergedValue` would write back this render's copy of every other answer, which is stale
    // when the change comes from a file upload that finished after the respondent kept editing.
    onChange(responseData, changedChoiceIds);

    if (
      shouldTriggerAutoProgress({
        changedElementId: elementId,
        mergedValue,
        autoProgressElement,
        isAlreadyInFlight: autoProgressingInFlightRef.current,
      })
    ) {
      autoProgressingInFlightRef.current = true;
      setIsAutoProgressing(true);
      // The selection is committed and the card is about to leave: drop focus now so
      // the focus ring doesn't linger on the answered option during the submit delay
      // (it read as a flashing ring). The next card focuses its first control on mount.
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
      // Defer submission so element-level change handlers can finalize TTC updates first.
      setTimeout(() => {
        try {
          const blockTtc = collectTtcValues();
          onSubmit(blockResponses, blockTtc);
        } finally {
          autoProgressingInFlightRef.current = false;
          setIsAutoProgressing(false);
        }
      }, AUTO_PROGRESS_SUBMIT_DELAY_MS);
    }
  };

  // Handler to collect TTC values synchronously (called from element form submissions)
  const handleTtcCollect = (elementId: string, elementTtc: number) => {
    ttcCollectorRef.current[elementId] = elementTtc;
  };

  // Handle prefilling at block level (both skipPrefilled and regular prefilling)
  useEffect(() => {
    // Every element of the block, not only those shown now: a prefill that reveals a required
    // follow-up keeps the page open for it (`getBlockPrefill`).
    const { data: prefilledData, autoSubmit } = getBlockPrefill(block, prefilledResponseData, skipPrefilled);
    if (Object.keys(prefilledData).length === 0) return;

    // Apply all prefilled values in one atomic operation
    onChange(prefilledData);

    if (autoSubmit) {
      const prefilledTtc: TResponseTtc = {};
      block.elements.forEach((element) => {
        prefilledTtc[element.id] = 0; // 0 TTC for prefilled/skipped questions
      });
      setTtc({ ...ttc, ...prefilledTtc });

      // Auto-submit the entire block (skip to next)
      setTimeout(() => {
        onSubmit(prefilledData, prefilledTtc);
      }, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only run once when block mounts
  }, []);

  // Find the first invalid form
  const findFirstInvalidForm = (answers: TResponseData): HTMLFormElement | null => {
    let firstInvalidForm: HTMLFormElement | null = null;

    for (const element of elements) {
      const form = elementFormRefs.current.get(element.id);
      if (form && !validateElementForm(element, form, answers)) {
        firstInvalidForm ??= form;
      }
    }

    return firstInvalidForm;
  };

  // Collect TTC values from forms
  const collectTtcValues = (): TResponseTtc => {
    // Clear the TTC collector before collecting new values
    ttcCollectorRef.current = {};

    // Call each form's submit method to trigger TTC calculation
    elements.forEach((element) => {
      const form = elementFormRefs.current.get(element.id);
      if (form) {
        form.requestSubmit();
      }
    });

    // Collect TTC from the ref (populated synchronously by form submissions)
    const blockTtc: TResponseTtc = {};
    elements.forEach((element) => {
      if (ttcCollectorRef.current[element.id] !== undefined) {
        blockTtc[element.id] = ttcCollectorRef.current[element.id];
      } else if (ttc[element.id] !== undefined) {
        blockTtc[element.id] = ttc[element.id];
      }
    });

    return blockTtc;
  };

  // Collect responses for all elements in this block
  const collectBlockResponses = (answers: TResponseData = value): TResponseData => {
    const blockResponses: TResponseData = {};
    elements.forEach((element) => {
      if (answers[element.id] !== undefined) {
        blockResponses[element.id] = answers[element.id];
      }
    });
    return blockResponses;
  };

  const handleBlockSubmit = (e?: Event) => {
    if (e) {
      e.preventDefault();
    }
    // A Signature that is drawn but not uploaded yet counts as answered for validation, and one that was
    // just cleared counts as empty.
    const answers = answersForValidation(value, submitContributorsRef.current);

    // Run centralized validation for elements that support it
    const errorMap = validateBlockResponses(elements, answers, languageCode);

    // Check if there are any validation errors from centralized validation
    const hasValidationErrors = Object.keys(errorMap).length > 0;

    if (hasValidationErrors) {
      setElementErrors(errorMap);

      // Find the first element with an error, scroll to its input area (not the headline)
      // and move focus to its first invalid control so keyboard users can fix it directly.
      const firstErrorElementId = Object.keys(errorMap)[0];
      const form = elementFormRefs.current.get(firstErrorElementId);
      if (form) {
        const scrollTarget = form.querySelector("[data-element-input]") ?? form;
        scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
        // Defer so aria-invalid from the new error state is in the DOM.
        requestAnimationFrame(() => {
          focusFirstControl(form, true);
        });
      }
      return;
    }

    // Also run legacy validation for elements not yet migrated to centralized validation
    const firstInvalidForm = findFirstInvalidForm(answers);
    if (firstInvalidForm) {
      const scrollTarget = firstInvalidForm.querySelector("[data-element-input]") ?? firstInvalidForm;
      scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
      requestAnimationFrame(() => {
        focusFirstControl(firstInvalidForm, true);
      });
      return;
    }

    // Clear any previous errors
    setElementErrors({});

    // Collect TTC and responses, then submit
    const blockTtc = collectTtcValues();

    if (submitContributorsRef.current.size === 0) {
      onSubmit(collectBlockResponses(), blockTtc);
      return;
    }
    // A press while an earlier one is still uploading does nothing (the runner guards it too).
    if (isSubmitting) return;

    // Upload on Next: elements that produce their answer now (the Signature renders and uploads its
    // image) are awaited before the block advances. A failure leaves the card as it is, with the
    // element's own error showing, and pressing Next again retries. What advances is the snapshot that
    // was just validated, never the card's state after the upload.
    pendingSubmitRef.current = onSubmit;
    pendingTtcRef.current = blockTtc;
    submitRunner.run(collectBlockResponses(answers));
  };

  const isActionRowSticky = fullSizeCards && !isCardless;

  return (
    <div ref={containerRef} className={cn("space-y-6", fullSizeCards ? "h-full" : "")}>
      {/* Scrollable container for the entire block */}
      <ScrollableContainer fullSizeCards={fullSizeCards} disableInternalScroll={isCardless}>
        <div className={isActionRowSticky ? undefined : "space-y-6"}>
          {/* While Next uploads, the card's other inputs are read-only: the answers sent are the ones that were
              just validated, so an edit made now would be silently dropped. No margin utility: it would
              beat the space-y-6 gap above the action row. The preflight already zeroes a fieldset's margin. */}
          <fieldset disabled={isSubmitting} className="min-w-0 space-y-6 border-0 p-0">
            {elements.map((element, index) => {
              const isFirstElement = index === 0;

              return (
                <ElementConditional
                  key={element.id}
                  surveyLanguages={surveyLanguages}
                  element={element}
                  value={value[element.id]}
                  collectedChoiceIds={Object.getOwnPropertyDescriptor(choiceIds ?? {}, element.id)?.value}
                  onChange={(responseData, changedIds) =>
                    handleElementChange(element.id, responseData, changedIds)
                  }
                  onFileUpload={onFileUpload}
                  languageCode={languageCode}
                  ttc={ttc}
                  setTtc={setTtc}
                  surveyId={surveyId}
                  autoFocusEnabled={autoFocusEnabled && isFirstElement}
                  currentElementId={currentElementId}
                  onOpenExternalURL={onOpenExternalURL}
                  dir={dir}
                  formRef={(ref) => {
                    if (ref) {
                      elementFormRefs.current.set(element.id, ref);
                    } else {
                      elementFormRefs.current.delete(element.id);
                    }
                  }}
                  onTtcCollect={handleTtcCollect}
                  errorMessage={getFirstErrorMessage(elementErrors, element.id)}
                  fieldErrorMessages={getFormFieldErrorMessages(elementErrors, element.id)}
                  signatureDrafts={signatureDrafts}
                  registerSubmitContributor={registerSubmitContributor}
                  disabled={isSubmitting}
                />
              );
            })}
          </fieldset>

          <div
            className={cn(
              "flex w-full flex-row-reverse justify-between",
              // The gap lives in the row's own padding: a margin on the elements scrolls away and
              // leaves the sticky row flush against the last input.
              isActionRowSticky ? "bg-survey-bg sticky bottom-0 pt-6" : ""
            )}>
            <div>
              {shouldHideSubmitButton ? (
                // Keep layout symmetry for Back button positioning (LTR/RTL).
                <div aria-hidden="true" className="mb-1 h-(--fb-button-height)" />
              ) : (
                <SubmitButton
                  buttonLabel={
                    block.buttonLabel ? getLocalizedValue(block.buttonLabel, languageCode) : undefined
                  }
                  isLastQuestion={isLastBlock}
                  onClick={handleBlockSubmit}
                  disabled={isSubmitting}
                  tabIndex={0}
                />
              )}
            </div>
            {!isFirstBlock && !isBackButtonHidden && (
              <BackButton
                backButtonLabel={
                  block.backButtonLabel ? getLocalizedValue(block.backButtonLabel, languageCode) : undefined
                }
                onClick={onBack}
                disabled={isSubmitting}
                tabIndex={0}
              />
            )}
          </div>
        </div>
      </ScrollableContainer>
    </div>
  );
}
