"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { TLinkSurveyContinuationResource } from "@/app/api/internal/link-survey-continuations/serializers";
import {
  SurveyClientWrapper,
  type SurveyClientWrapperProps,
} from "@/modules/survey/link/components/survey-client-wrapper";
import { continueLinkSurvey } from "@/modules/survey/link/lib/api-client";
import { getStoredHiddenFields } from "@/modules/survey/link/lib/hidden-fields";
import { type TOpenOutcome, openWithRetry } from "@/modules/survey/link/lib/open-with-retry";
import { getLinkAnswers } from "@/modules/survey/link/lib/prefill";

type ContinuableSurveyProps = Readonly<
  Omit<SurveyClientWrapperProps, "continuedResponse" | "continuedEmbeddedData" | "applyLinkAnswers"> & {
    /** The page came with a key for this link, so there may be an unfinished response to continue. */
    mayContinue: boolean;
  }
>;

/**
 * A survey link, continued where this browser left it (ADR 0119). Without a key it renders the survey at once
 * and makes no extra request.
 */
export const ContinuableSurvey = ({ mayContinue, ...props }: ContinuableSurveyProps) =>
  mayContinue && props.distributionId ? (
    <ContinuedSurvey {...props} distributionId={props.distributionId} />
  ) : (
    <SurveyClientWrapper {...props} />
  );

/**
 * Asks for the earlier answers before the survey is drawn. When there are none the survey starts empty. A call
 * that fails twice shows the page's error screen instead: starting empty would hide the respondent's answers
 * and save a second response.
 */
const ContinuedSurvey = ({
  distributionId,
  ...props
}: Omit<ContinuableSurveyProps, "mayContinue"> & Readonly<{ distributionId: string }>) => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const verifyToken = searchParams.get("verify") ?? undefined;
  // Only a link that skips its prefilled answers, as an email embed's does, can replace an earlier one.
  const linkAnswers =
    searchParams.get("skipPrefilled") === "true"
      ? getLinkAnswers(props.survey, searchParams, props.languageCode)
      : undefined;
  const [outcome, setOutcome] = useState<TOpenOutcome<TLinkSurveyContinuationResource>>();
  // One call per page, also under StrictMode.
  const requested = useRef(false);
  const surveyId = props.survey.id;
  const { pinAuthToken } = props;

  useEffect(() => {
    if (requested.current) return;
    requested.current = true;
    void openWithRetry(() =>
      continueLinkSurvey({ surveyId, distributionId, pinAuthToken, verifyToken, linkAnswers })
    ).then((result) => {
      // The link closed since the page loaded: show what a fresh load would.
      if (result.kind === "gone") router.refresh();
      else setOutcome(result);
    });
  }, [surveyId, distributionId, pinAuthToken, verifyToken, linkAnswers, router]);

  // Thrown while rendering, so the page's error screen shows, with its Try again.
  if (outcome?.kind === "failed") throw outcome.error;
  if (outcome?.kind !== "opened") return null;
  const { continuedResponse, embeddedData, applyLinkAnswers } = outcome.value;

  return (
    <SurveyClientWrapper
      {...props}
      distributionId={distributionId}
      {...(continuedResponse && {
        continuedResponse,
        applyLinkAnswers,
        continuedEmbeddedData: getStoredHiddenFields(embeddedData),
      })}
    />
  );
};
