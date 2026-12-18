import { useCallback, useEffect, useRef } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { isSafeLinkUrl } from "@formbricks/survey-ui";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TResponseData, type TResponseVariables } from "@formbricks/types/responses";
import { type TSurveyEndScreenCard, type TSurveyRedirectUrlCard } from "@formbricks/types/surveys/types";
import { SubmitButton } from "@/components/buttons/submit-button";
import { ElementMedia } from "@/components/general/element-media";
import { Headline } from "@/components/general/headline";
import { LoadingSpinner } from "@/components/general/loading-spinner";
import { Subheader } from "@/components/general/subheader";
import { ScrollableContainer } from "@/components/wrappers/scrollable-container";
import { getLocalizedValue } from "@/lib/i18n";
import { getI18nLanguage } from "@/lib/i18n-utils";
import { replaceRecallInfo } from "@/lib/recall";

interface EndingCardProps {
  survey: TJsWorkspaceStateSurvey;
  endingCard: TSurveyEndScreenCard | TSurveyRedirectUrlCard;
  isRedirectDisabled: boolean;
  isResponseSendingFinished: boolean;
  autoFocusEnabled: boolean;
  isCurrent: boolean;
  languageCode: string;
  /**
   * The recall lookup map, not the raw response: `survey.tsx` merges reserved-field values UNDER the
   * response data (`mergeReservedValues`) before passing it, so reserved fields resolve in ending
   * copy *and* in the redirect URL that `processAndRedirect` interpolates. A declared field of the
   * same name still wins. Read only by `replaceRecallInfo` — anything that needs the respondent's
   * actual answers must take its own prop rather than reusing this one.
   *
   * For endings it also carries the response ID once the server acknowledged it (ENG-6864). Until then
   * a `responseId` token uses its fallback; the copy updates when the ID arrives, the auto-redirect
   * does not fire again.
   */
  responseData: TResponseData;
  variablesData: TResponseVariables;
  onOpenExternalURL?: (url: string) => void | Promise<void>;
  isPreviewMode: boolean;
  fullSizeCards: boolean;
  isCardless?: boolean;
  isOfflineWithPending?: boolean;
}

export function EndingCard({
  survey,
  endingCard,
  isRedirectDisabled,
  isResponseSendingFinished,
  autoFocusEnabled,
  isCurrent,
  languageCode,
  responseData,
  variablesData,
  onOpenExternalURL,
  isPreviewMode,
  fullSizeCards,
  isCardless = false,
  isOfflineWithPending = false,
}: Readonly<EndingCardProps>) {
  const { t } = useTranslation();
  const dayFirstLocale = getI18nLanguage(languageCode, survey.languages);
  const containerRef = useRef<HTMLDivElement>(null);

  // When the ending card has no button, nothing receives focus on arrival and
  // screen readers are left announcing the surrounding dialog. Focus the card
  // container instead so the thank-you message is read in place.
  const hasButton = endingCard.type === "endScreen" && Boolean(endingCard.buttonLabel);
  useEffect(() => {
    if (isCurrent && autoFocusEnabled && isResponseSendingFinished && !hasButton) {
      containerRef.current?.focus();
    }
  }, [isCurrent, autoFocusEnabled, isResponseSendingFinished, hasButton]);
  const media =
    endingCard.type === "endScreen" && (endingCard.imageUrl ?? endingCard.videoUrl) ? (
      <ElementMedia
        imgUrl={endingCard.imageUrl}
        videoUrl={endingCard.videoUrl}
        altText={getLocalizedValue(endingCard.imageAltText, languageCode)}
      />
    ) : null;

  const checkmark = (
    <div className="text-brand-readable flex flex-col items-center justify-center">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth="1.5"
        stroke="currentColor"
        className="h-24 w-24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
      <span className="bg-brand mb-[10px] inline-block h-1 w-16 rounded-[100%]" />
    </div>
  );

  /** Navigates to the URL once recall has filled it in; returns whether it did (a safe URL). */
  const processAndRedirect = useCallback(
    (urlString: string): boolean => {
      try {
        const url = replaceRecallInfo(urlString, responseData, variablesData, languageCode, "text");
        // The scheme has to be constrained, not just parseable: `new URL()` accepts `javascript:`, which
        // executes on the survey's own origin once it reaches `location.replace()`. Recall values are
        // substituted into the URL first, so the check has to run on the final string. Draft surveys are
        // written without schema validation, so a stored link can carry an unsafe scheme.
        if (url && isSafeLinkUrl(url)) {
          if (onOpenExternalURL) {
            void onOpenExternalURL(url);
          } else {
            window.top?.location.replace(url);
          }
          return true;
        } else if (url) {
          console.error("Refusing to redirect to an unsafe URL after recall processing");
        }
      } catch (error) {
        console.error("Invalid URL after recall processing:", error);
      }
      return false;
    },
    [languageCode, onOpenExternalURL, responseData, variablesData]
  );

  const handleSubmit = useCallback(() => {
    if (isOfflineWithPending) return;
    if (!isRedirectDisabled && endingCard.type === "endScreen" && endingCard.buttonLink) {
      processAndRedirect(endingCard.buttonLink);
    }
  }, [endingCard, isOfflineWithPending, isRedirectDisabled, processAndRedirect]);

  // The auto-redirect fires once per ending. The effect below re-runs whenever the recall map changes,
  // and the response ID can arrive after the redirect already left with its fallback (ENG-6864): a
  // second navigation would hand the respondent to the target twice. Keyed by ending id, because this
  // card is not remounted when another ending takes its place, and that ending must still redirect.
  // Recorded only once a safe URL is dispatched: a URL the safety check refuses until the ID arrives
  // (`https://#recall:responseId/fallback:#`) must still redirect when the ID makes it valid.
  const autoRedirectedEndingIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      isCurrent &&
      autoRedirectedEndingIdRef.current !== endingCard.id &&
      !isRedirectDisabled &&
      endingCard.type === "redirectToUrl" &&
      endingCard.url &&
      isResponseSendingFinished
    ) {
      if (processAndRedirect(endingCard.url)) autoRedirectedEndingIdRef.current = endingCard.id;
    }

    const handleEnter = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        handleSubmit();
      }
    };

    if (isCurrent && survey.type === "link") {
      document.addEventListener("keydown", handleEnter);
    } else {
      document.removeEventListener("keydown", handleEnter);
    }

    return () => {
      document.removeEventListener("keydown", handleEnter);
    };
  }, [
    endingCard,
    handleSubmit,
    isCurrent,
    isRedirectDisabled,
    isResponseSendingFinished,
    processAndRedirect,
    survey.type,
  ]);

  return (
    <ScrollableContainer fullSizeCards={fullSizeCards} disableInternalScroll={isCardless}>
      <div ref={containerRef} tabIndex={-1} className="text-center outline-none">
        {isResponseSendingFinished ? (
          <>
            {endingCard.type === "endScreen" && (
              <div>
                {media ?? (endingCard.hideDefaultIcon ? null : checkmark)}
                <div>
                  <Headline
                    alignTextCenter
                    headline={replaceRecallInfo(
                      getLocalizedValue(endingCard.headline, languageCode),
                      responseData,
                      variablesData,
                      languageCode,
                      "rich",
                      dayFirstLocale
                    )}
                  />
                  <Subheader
                    subheader={replaceRecallInfo(
                      getLocalizedValue(endingCard.subheader, languageCode),
                      responseData,
                      variablesData,
                      languageCode,
                      "rich",
                      dayFirstLocale
                    )}
                  />
                  {endingCard.buttonLabel ? (
                    <div className="mt-6 flex w-full flex-col items-center justify-center space-y-4">
                      <SubmitButton
                        buttonLabel={replaceRecallInfo(
                          getLocalizedValue(endingCard.buttonLabel, languageCode),
                          responseData,
                          variablesData,
                          languageCode,
                          "text",
                          dayFirstLocale
                        )}
                        isLastQuestion={false}
                        focus={isCurrent ? autoFocusEnabled : false}
                        onClick={handleSubmit}
                        disabled={isOfflineWithPending}
                      />
                    </div>
                  ) : null}
                </div>
              </div>
            )}
            {endingCard.type === "redirectToUrl" && (
              <>
                {isPreviewMode ? (
                  <div>
                    <Headline alignTextCenter headline={t("common.respondents_will_not_see_this_card")} />
                    <Subheader subheader={t("common.they_will_be_redirected_immediately")} />
                  </div>
                ) : (
                  <div className="my-3">
                    <LoadingSpinner />
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <div className="my-3">
              <LoadingSpinner />
            </div>
            {/* A transient status message, not a section heading — it used to be an <h1>, which
                put a second top-level heading on the page and skipped the survey's structure. */}
            <p className="text-brand-readable">{t("common.sending_responses")}</p>
          </>
        )}
        {isOfflineWithPending && isResponseSendingFinished && (
          <div className="mx-auto mt-5 flex w-fit items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="h-4 w-4 shrink-0 text-amber-500">
              <path
                fillRule="evenodd"
                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.345 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
                clipRule="evenodd"
              />
            </svg>
            <p className="text-xs text-amber-700">{t("common.response_saved_offline")}</p>
          </div>
        )}
      </div>
    </ScrollableContainer>
  );
}
