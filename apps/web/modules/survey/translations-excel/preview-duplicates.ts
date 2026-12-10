import type { TI18nString } from "@formbricks/types/i18n";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { findLanguageCodesForDuplicateLabels } from "@formbricks/types/surveys/validation";
import { addMultiLanguageLabels, extractLanguageCodes } from "@/lib/i18n/utils";
import { syncCarriedForwardOptions } from "@/modules/survey/editor/lib/carry-forward";
import { setTranslationAtPathMutable } from "@/modules/survey/multi-language-surveys/lib/utils";
import type { TTranslationsIssue, TTranslationsPreviewChange, TTranslationsPreviewLanguage } from "./types";

/** The translations preview's duplicate-label check: the one the editor's Save runs, before Apply (ENG-4009). */

type TLabelledElement = TSurveyElement & {
  choices?: { label?: TI18nString }[];
  rows?: { label?: TI18nString }[];
  columns?: { label?: TI18nString }[];
};

const labelsOfList = (entries: { label?: TI18nString }[]): TI18nString[] =>
  entries.map(({ label }) => label).filter((label): label is TI18nString => label !== undefined);

const duplicateIssuesForElement = (
  element: TLabelledElement,
  survey: TSurvey,
  changedLanguages: ReadonlySet<string>
): TTranslationsIssue[] => {
  const issues: TTranslationsIssue[] = [];
  for (const list of ["choices", "rows", "columns"] as const) {
    const entries = element[list];
    if (!entries || entries.length === 0) continue;
    const duplicates = findLanguageCodesForDuplicateLabels(labelsOfList(entries), survey.languages);
    for (const code of duplicates) {
      if (!changedLanguages.has(code)) continue;
      issues.push({
        code: "duplicate_labels",
        severity: "warning",
        language: code,
        params: { elementId: element.id, list },
      });
    }
  }
  return issues;
};

const duplicateLabelsFor = (survey: TSurvey, changedLanguages: ReadonlySet<string>): TTranslationsIssue[] => {
  const issues: TTranslationsIssue[] = [];
  for (const block of survey.blocks) {
    for (const element of block.elements as TLabelledElement[]) {
      issues.push(...duplicateIssuesForElement(element, survey, changedLanguages));
    }
  }
  return issues;
};

const addValidationLanguages = (
  survey: TSurvey,
  languages: TTranslationsPreviewLanguage[],
  workspaceId: string
): void => {
  for (const language of languages) {
    if (language.status === "add-to-survey" && language.workspaceLanguage) {
      survey.languages.push({ enabled: true, default: false, language: language.workspaceLanguage });
    } else if (language.status === "create-in-workspace") {
      // A stub with the create's canonical code, so duplicate labels in a language the user is about to
      // create are checked too. The real language replaces it at Apply.
      survey.languages.push({
        enabled: true,
        default: false,
        language: {
          id: `new-${language.canonicalCode}`,
          code: language.canonicalCode,
          alias: null,
          workspaceId,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      });
    }
  }
};

/** Validate the result the same way the editor's Save does, so a duplicate label is reported in time. */
const duplicateKey = (issue: TTranslationsIssue): string =>
  `${String(issue.params?.elementId ?? "")}:${String(issue.params?.list ?? "")}:${issue.language ?? ""}`;

const applyValidationChanges = (survey: TSurvey, changes: TTranslationsPreviewChange[]): void => {
  for (const change of changes) {
    setTranslationAtPathMutable(survey, change.path, change.textKey, change.next, change.defaultValue);
  }
};

// The check only reads labels, so the ids a sync would give new show-if conditions do not matter.
const syncCarried = (survey: TSurvey): TSurvey => syncCarriedForwardOptions(survey, () => "check");

export const validateDuplicateLabels = (
  localSurvey: TSurvey,
  finalLanguages: TTranslationsPreviewLanguage[],
  translationChanges: TTranslationsPreviewChange[],
  sourceChanges: TTranslationsPreviewChange[],
  issues: TTranslationsIssue[]
): void => {
  const changedLanguages = new Set(translationChanges.map(({ textKey }) => textKey));
  const sourceLanguages = new Set(sourceChanges.map(({ textKey }) => textKey));
  if (changedLanguages.size === 0 && sourceLanguages.size === 0) return;

  // Changes are applied by the index paths of `localSurvey`, then the carried-forward copies are synced, as
  // Apply does: the sync can move options, and a change can collide with a copy's own options.
  const unsynced = structuredClone(localSurvey);
  addValidationLanguages(unsynced, finalLanguages, localSurvey.workspaceId);
  if (unsynced.languages.length > localSurvey.languages.length) {
    addMultiLanguageLabels(unsynced, extractLanguageCodes(unsynced.languages));
  }
  applyValidationChanges(unsynced, translationChanges);
  const validationSurvey = syncCarried(structuredClone(unsynced));
  issues.push(...duplicateLabelsFor(validationSurvey, changedLanguages));

  // A source edit is only applied when the user ticks its checkbox, but it can create a duplicate in
  // the default language just like a translation can. Warn only about duplicates it would introduce,
  // so the message can say that the source update is the cause.
  if (sourceLanguages.size === 0) return;
  const baseline = new Set(duplicateLabelsFor(validationSurvey, sourceLanguages).map(duplicateKey));
  applyValidationChanges(unsynced, sourceChanges);
  for (const issue of duplicateLabelsFor(syncCarried(unsynced), sourceLanguages)) {
    if (baseline.has(duplicateKey(issue))) continue;
    issues.push({ ...issue, params: { ...issue.params, source: 1 } });
  }
};
