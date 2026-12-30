import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SurveyContainerProps,
  TSurveyResponseSave,
  TSurveyRestartResult,
} from "@formbricks/types/formbricks-surveys";
import { useContinueSecret } from "@/lib/continue-secret";
import { getEndingCloseDelay } from "@/lib/ending-close";
import { getSurveyDisplayName, hasSurveyInstructions } from "@/lib/survey-page";
import { getSurveyLanguageTag, isRTLLanguage } from "@/lib/utils";
import { SurveyContainer } from "../wrappers/survey-container";
import { Survey } from "./survey";

export function RenderSurvey(props: Readonly<SurveyContainerProps>) {
  const [isOpen, setIsOpen] = useState(true);
  const onFinishedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { onClose, onClosing, onLanguageChange } = props;
  const { isProgressSaved, onResponseSaved, onRestart } = useContinueSecret(props);
  const [activeLanguageCode, setActiveLanguageCode] = useState(props.languageCode);

  // Direction is derived during render from the ACTIVE language and the survey, the same inputs the
  // lang attribute below resolves from, so the two cannot disagree. Keying it on props.languageCode
  // instead would miss every change that does not come from the host: a language switch, or a
  // fallback when the active language is no longer configured. That combination is what produced
  // conflicting attributes — lang="en-US" next to dir="rtl" — on a survey whose selected language
  // had been removed. isRTLLanguage reads the survey's language list, and for a survey with none
  // configured it sniffs the direction from the content itself.
  const dir = isRTLLanguage(props.survey, activeLanguageCode) ? "rtl" : "ltr";

  // Survey declares its own language on the #fbjs root (WCAG 3.1.1). This is the only place that
  // covers embedded and app surveys: a link survey's host also sets <html lang>, but the JS widget
  // is dropped into someone else's document and must never touch it, so without this it inherits
  // the host page's language no matter what language the survey is in.
  //
  // The active language lives in Survey's own state, and it already reports every change through
  // onLanguageChange. Wrapping that callback keeps a single source of truth rather than adding a
  // second channel out of Survey.
  //
  // Only the CODE is held in state; the tag is resolved during render. That keeps this callback's
  // identity stable — `onLanguageChange` is a public prop and Survey's reporting effect is keyed on it,
  // so a callback rebuilt on every survey-object change would re-fire that effect on renders where no
  // language changed (the editor preview builds a fresh survey object on every keystroke). It also
  // means a survey edited mid-session — a language disabled or removed — re-resolves the tag on the
  // next render rather than leaving a stale one on the DOM.
  const handleLanguageChange = useCallback(
    (languageCode: string) => {
      setActiveLanguageCode(languageCode);
      onLanguageChange?.(languageCode);
    },
    [onLanguageChange]
  );

  // A host that keeps the browser's key (Finish later) says after each save whether it did. Until then, and
  // for every other host, `isProgressSaved` counts. Stable, since the survey's response queue is keyed on it.
  const [isKeyKept, setIsKeyKept] = useState<boolean>();
  // An answer about a save from before a Restart says nothing about the new response.
  const restartCountRef = useRef(0);
  const handleResponseSaved = useCallback(
    async (save: TSurveyResponseSave) => {
      const restartCount = restartCountRef.current;
      const isKept = (await onResponseSaved?.(save)) ?? false;
      if (restartCount === restartCountRef.current) setIsKeyKept(isKept);
      return isKept;
    },
    [onResponseSaved]
  );

  // Restart (Finish later) mounts the survey anew, as opening it does. What the host returned wins over its
  // props, which still describe the response that was just ended or emptied. The survey starts empty on its first
  // page: what the link fills in and where it starts are for its first opening.
  const [restarted, setRestarted] = useState<TSurveyRestartResult & { count: number; languageCode?: string }>(
    { count: 0 }
  );
  const restart = async () => {
    const result = (await onRestart?.()) ?? {};
    restartCountRef.current += 1;
    // The key is gone: the line returns once the next answer is saved.
    if (onResponseSaved) setIsKeyKept(false);
    setRestarted(({ count }) => ({ ...result, count: count + 1, languageCode: activeLanguageCode }));
    return result;
  };

  const languageTag = getSurveyLanguageTag(props.survey, activeLanguageCode);

  const close = useCallback(() => {
    if (onFinishedTimeoutRef.current) {
      clearTimeout(onFinishedTimeoutRef.current);
      onFinishedTimeoutRef.current = null;
    }

    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }

    setIsOpen(false);
    onClosing?.();

    closeTimeoutRef.current = setTimeout(() => {
      onClose?.();
    }, 1000);
  }, [onClose, onClosing]);

  useEffect(() => {
    return () => {
      if (onFinishedTimeoutRef.current) {
        clearTimeout(onFinishedTimeoutRef.current);
      }

      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
    };
  }, []);

  if (!isOpen) {
    return null;
  }

  const mode = props.mode ?? "modal";
  // Only an inline survey can sit in a frame of its caller's (ADR 0107); a modal survey is its own frame.
  const embedded = mode === "inline" && props.embedded === true;
  const hasOverlay = props.overlay && props.overlay !== "none";
  // A modal survey with no overlay appears over a page the user is still working in, often mid-form.
  // Moving the caret into the survey on open would pull them out of the field they are typing in, so
  // leave focus where it is. With an overlay the page is blocked anyway, so taking focus is correct.
  // Only ever force this off — everything else keeps the existing default (see survey.tsx).
  const autoFocus = props.autoFocus ?? (mode === "modal" && !hasOverlay ? false : undefined);

  return (
    <SurveyContainer
      mode={mode}
      placement={props.placement}
      overlay={props.overlay}
      overlayAppearance={props.survey.overlayAppearance}
      clickOutside={props.clickOutside}
      onClose={close}
      onCardRectChange={props.onCardRectChange}
      isOpen={isOpen}
      dir={dir}
      surveyName={getSurveyDisplayName(props.survey.name)}
      hasInstructions={hasSurveyInstructions(props.survey)}
      lang={languageTag}>
      <Survey
        {...props}
        key={restarted.count}
        {...(restarted.count > 0 && {
          continuedResponse: restarted.continuedResponse,
          hiddenFieldsRecord: restarted.hiddenFieldsRecord ?? props.hiddenFieldsRecord,
          languageCode: restarted.languageCode ?? props.languageCode,
          prefillResponseData: undefined,
          skipPrefilled: undefined,
          startAtQuestionId: undefined,
        })}
        onRestart={onRestart && restart}
        isProgressSaved={isKeyKept ?? isProgressSaved}
        onResponseSaved={onResponseSaved && handleResponseSaved}
        embedded={embedded}
        onLanguageChange={handleLanguageChange}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- renamed to autoFocusEnabled; focus is imperative
        autoFocus={restarted.count > 0 || autoFocus}
        clickOutside={hasOverlay ? props.clickOutside : true}
        onClose={close}
        onFinished={(responseId?: string) => {
          props.onFinished?.(responseId);

          const closeDelay = getEndingCloseDelay({ survey: props.survey, mode });
          if (closeDelay !== null) {
            onFinishedTimeoutRef.current = setTimeout(close, closeDelay);
          }
        }}
        dir={dir}
        // The language switch reports through onLanguageChange, which moves `dir` above; a host's
        // own setDir is still not forwarded.
        setDir={undefined}
      />
    </SurveyContainer>
  );
}
