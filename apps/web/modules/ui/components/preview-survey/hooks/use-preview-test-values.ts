import { useMemo, useState } from "react";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { findReservedFieldUse } from "@/modules/survey/lib/field-use";
import type { TTestValuesOpenRequest } from "../components/test-values-control";
import { findStartScreenOut, getScreenOutFieldKey } from "../lib/start-screen-out";
import {
  PAGE_URL_TEST_VALUE_KEY,
  getPreviewStartKey,
  getTestValueEntries,
  getTestValueFields,
  withPageUrlField,
} from "../lib/test-values";
import { getPreviewPageUrl } from "../lib/utils";

/**
 * The preview's Test values and what follows from them: the hidden fields and page address it runs with,
 * the key it restarts on, and the banner that explains a start screened out by a rule before the first
 * question.
 */
export const usePreviewTestValues = ({
  survey,
  jsSurvey,
  languageCode,
  describeStartRule,
}: Readonly<{
  survey: TSurvey;
  jsSurvey: TJsWorkspaceStateSurvey;
  languageCode: string;
  describeStartRule?: (rule: TSurveyBlockLogic, survey: TSurvey) => string;
}>) => {
  // "Test values" (ENG-6932): URL parameters and hidden fields for the preview, empty by default. The
  // rules before the first question run when the survey loads, so the preview is keyed by the values
  // and those rules, and starts over whenever they change.
  const [testValues, setTestValues] = useState<Record<string, string>>({});
  const testValueFields = useMemo(
    () =>
      withPageUrlField(
        getTestValueFields(survey),
        findReservedFieldUse(survey, PAGE_URL_TEST_VALUE_KEY) !== null
      ),
    [survey]
  );
  // What the preview runs with: each value as its field's link would carry it (ENG-6953).
  const testValueEntries = useMemo(
    () => getTestValueEntries(testValues, testValueFields),
    [testValues, testValueFields]
  );
  // The page address is not a hidden field: the renderer reads it as the page it runs on.
  const pageUrlField = testValueFields.find((field) => field.isPageUrl);
  const previewPageUrl = getPreviewPageUrl(Boolean(pageUrlField), testValues[PAGE_URL_TEST_VALUE_KEY]);
  const hiddenFieldsRecord = useMemo(
    () =>
      Object.fromEntries(
        testValueEntries.filter(([key]) => !(pageUrlField && key === PAGE_URL_TEST_VALUE_KEY))
      ),
    [testValueEntries, pageUrlField]
  );
  // The strip's Clear (ENG-6969 T13 ②): no values means a new start key, so the preview restarts.
  const clearTestValues = () => setTestValues({});
  // Bumped to start the preview over with a new start key: when an app survey without endings
  // finishes (`onFinished` in `PreviewSurvey`), and on every Apply of the Test values (`applyTestValues`).
  const [previewRun, setPreviewRun] = useState(0);
  const previewStartKey = useMemo(
    () =>
      getPreviewStartKey(
        previewPageUrl
          ? { ...hiddenFieldsRecord, [PAGE_URL_TEST_VALUE_KEY]: previewPageUrl }
          : hiddenFieldsRecord,
        survey.startLogic ?? [],
        previewRun
      ),
    [hiddenFieldsRecord, previewPageUrl, survey.startLogic, previewRun]
  );
  // "Set test values" on the banner opens the Test values panel on the field its rule reads.
  const [testValuesOpenRequest, setTestValuesOpenRequest] = useState<TTestValuesOpenRequest>();
  // Whether the preview left where it started to show a question the author picked (`PreviewSurvey`'s
  // follow effect): the banner then no longer describes what the preview shows. A new start resets it.
  const [hasFollowedQuestion, setHasFollowedQuestion] = useState(false);
  const [followResetKey, setFollowResetKey] = useState(previewStartKey);
  if (followResetKey !== previewStartKey) {
    setFollowResetKey(previewStartKey);
    setHasFollowedQuestion(false);
  }
  // Why the preview opened on an ending (ENG-6969 T13 ①): the rule before the first question that
  // screened it out with these test values, worked out here as the renderer decides it. Endings
  // reached later, by a block's rule, aren't explained: they depend on the answers typed in the preview.
  const startScreenOut = useMemo(
    () =>
      findStartScreenOut({
        survey: jsSurvey,
        hiddenFieldsRecord,
        languageCode,
        // The renderer runs in the editor's page, so a reserved `url` reads the editor's address,
        // unless Test values give one.
        meta: { url: previewPageUrl ?? (typeof window === "undefined" ? undefined : window.location.href) },
      }),
    [jsSurvey, hiddenFieldsRecord, languageCode, previewPageUrl]
  );
  const startScreenOutSummary =
    startScreenOut && describeStartRule ? describeStartRule(startScreenOut.rule, survey) : undefined;
  const openTestValuesForScreenOut =
    startScreenOut && testValueFields.length > 0
      ? () =>
          setTestValuesOpenRequest((current) => ({
            id: (current?.id ?? 0) + 1,
            fieldKey: getScreenOutFieldKey(
              startScreenOut.rule,
              testValueFields.map(({ key }) => key)
            ),
          }))
      : undefined;

  return {
    testValues,
    setTestValues,
    testValueFields,
    testValueEntries,
    previewPageUrl,
    hiddenFieldsRecord,
    clearTestValues,
    setPreviewRun,
    previewStartKey,
    testValuesOpenRequest,
    hasFollowedQuestion,
    setHasFollowedQuestion,
    startScreenOutSummary,
    openTestValuesForScreenOut,
  };
};
