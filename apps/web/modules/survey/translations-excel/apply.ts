import type { Language } from "@formbricks/database/prisma-browser";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { addMultiLanguageLabels, extractLanguageCodes } from "@/lib/i18n/utils";
import { setTranslationAtPathMutable } from "@/modules/survey/multi-language-surveys/lib/utils";
import type { TTranslationsIssue, TTranslationsPreview, TTranslationsPreviewChange } from "./types";

/**
 * Applying a reviewed translations preview to the editor's `localSurvey` (ENG-4009). Building the preview
 * lives in `preview.ts`; this module only adds the preview's languages, writes the changes it approved, and
 * reports what could not be created. Nothing is persisted: the caller puts the returned survey in the editor.
 */

export interface TTranslationsApplyResult {
  survey: TSurvey;
  applied: { translations: number; source: number; languagesAdded: number };
  issues: TTranslationsIssue[];
}

/**
 * Add the preview's new languages to the clone, creating a missing workspace language through the
 * callback. A failed creation skips that language's changes and reports it.
 */
const addPreviewLanguages = async ({
  survey,
  preview,
  createWorkspaceLanguage,
  issues,
}: {
  survey: TSurvey;
  preview: TTranslationsPreview;
  createWorkspaceLanguage: (code: string) => Promise<Language>;
  issues: TTranslationsIssue[];
}): Promise<{ addedCodes: string[]; failedCodes: Set<string> }> => {
  const addedCodes: string[] = [];
  const failedCodes = new Set<string>();
  for (const language of preview.languages) {
    if (language.status === "add-to-survey" && language.workspaceLanguage) {
      survey.languages.push({ enabled: true, default: false, language: language.workspaceLanguage });
      addedCodes.push(language.workspaceLanguage.code);
      continue;
    }
    if (language.status !== "create-in-workspace") continue;
    try {
      const created = await createWorkspaceLanguage(language.canonicalCode);
      survey.languages.push({ enabled: true, default: false, language: created });
      addedCodes.push(created.code);
    } catch {
      failedCodes.add(language.canonicalCode);
      issues.push({
        code: "language_not_in_workspace",
        severity: "warning",
        language: language.code,
        params: { code: language.canonicalCode, reason: "create_failed" },
      });
    }
  }
  return { addedCodes, failedCodes };
};

const applyChanges = (
  survey: TSurvey,
  changes: TTranslationsPreviewChange[],
  failedCodes: ReadonlySet<string>
): { translations: number; source: number } => {
  const applied = { translations: 0, source: 0 };
  for (const change of changes) {
    if (failedCodes.has(change.textKey)) continue;
    setTranslationAtPathMutable(survey, change.path, change.textKey, change.next, change.defaultValue);
    if (change.isSource) applied.source += 1;
    else applied.translations += 1;
  }
  return applied;
};

/**
 * Apply a reviewed preview to `localSurvey`. New workspace languages are created here, before the survey
 * is touched; a failed creation skips that language's changes and reports it. Nothing is persisted: the
 * caller puts the returned survey into the editor, which saves it later.
 */
export const applyTranslationsPreview = async ({
  localSurvey,
  preview,
  includeSource,
  createWorkspaceLanguage,
}: {
  localSurvey: TSurvey;
  preview: TTranslationsPreview;
  includeSource: boolean;
  createWorkspaceLanguage: (code: string) => Promise<Language>;
}): Promise<TTranslationsApplyResult> => {
  const survey = structuredClone(localSurvey);
  const issues: TTranslationsIssue[] = [...preview.issues];
  const { addedCodes, failedCodes } = await addPreviewLanguages({
    survey,
    preview,
    createWorkspaceLanguage,
    issues,
  });

  if (addedCodes.length > 0) {
    addMultiLanguageLabels(survey, extractLanguageCodes(survey.languages));
  }

  const applied = applyChanges(
    survey,
    [...(includeSource ? preview.sourceChanges : []), ...preview.translationChanges],
    failedCodes
  );

  return { survey, applied: { ...applied, languagesAdded: addedCodes.length }, issues };
};
