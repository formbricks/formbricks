import { createId } from "@paralleldrive/cuid2";
import type { Language } from "@formbricks/database/prisma-browser";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { addMultiLanguageLabels, extractLanguageCodes } from "@/lib/i18n/utils";
import { syncCarriedForwardOptions } from "@/modules/survey/editor/lib/carry-forward";
import { setTranslationAtPathMutable } from "@/modules/survey/multi-language-surveys/lib/utils";
import { indexSurveyTextsByLocator } from "./locator";
import type { TTranslationsIssue, TTranslationsPreview, TTranslationsPreviewChange } from "./types";

/**
 * Applying a reviewed translations preview to the editor's `localSurvey` (ENG-4009). Creating the
 * workspace languages the preview needs is a request of its own; building the preview lives in
 * `preview.ts`; this module writes the approved changes into the survey the editor holds when Apply is
 * pressed, and reports what it skipped. Nothing is persisted: the caller puts the returned survey in
 * the editor, which saves it later.
 */

export interface TTranslationsApplyResult {
  survey: TSurvey;
  applied: { translations: number; source: number; languagesAdded: number; skipped: number };
  issues: TTranslationsIssue[];
}

export interface TTranslationsCreatedLanguages {
  /** The languages created, by the canonical code the preview asked for. */
  created: Map<string, Language>;
  /** Canonical codes whose creation failed; the cells of those columns are skipped. */
  failedCodes: Set<string>;
  /** The failures, as the preview's report words them. */
  issues: TTranslationsIssue[];
}

/**
 * Languages one Apply creates at once. Enough that a multi-language workbook does not hold the dialog open
 * for one request after another, and low enough to stay under the languages endpoint's rate limit.
 */
const LANGUAGE_CREATE_CONCURRENCY = 3;

/**
 * Create the workspace languages the preview needs, before the survey is touched. A failed creation is
 * reported and its column skipped; the rest of the workbook still applies.
 */
export const createPreviewLanguages = async ({
  preview,
  createWorkspaceLanguage,
}: {
  preview: TTranslationsPreview;
  createWorkspaceLanguage: (code: string) => Promise<Language>;
}): Promise<TTranslationsCreatedLanguages> => {
  const codes = preview.languages
    .filter((language) => language.status === "create-in-workspace")
    .map((language) => language.canonicalCode);
  const created = new Map<string, Language>();

  for (let start = 0; start < codes.length; start += LANGUAGE_CREATE_CONCURRENCY) {
    const chunk = codes.slice(start, start + LANGUAGE_CREATE_CONCURRENCY);
    const results = await Promise.allSettled(
      chunk.map(async (code) => [code, await createWorkspaceLanguage(code)] as const)
    );
    for (const result of results) {
      if (result.status === "fulfilled") created.set(...result.value);
    }
  }

  const failedCodes = new Set(codes.filter((code) => !created.has(code)));
  const issues = preview.languages.flatMap((language): TTranslationsIssue[] =>
    language.status === "create-in-workspace" && failedCodes.has(language.canonicalCode)
      ? [
          {
            code: "language_not_in_workspace",
            severity: "warning",
            language: language.code,
            params: { code: language.canonicalCode, reason: "create_failed" },
          },
        ]
      : []
  );
  return { created, failedCodes, issues };
};

/**
 * Add the preview's new languages to the survey, in the preview's order. A language the survey gained
 * while the preview was open is not added twice.
 */
const addPreviewLanguages = ({
  survey,
  preview,
  createdLanguages,
}: {
  survey: TSurvey;
  preview: TTranslationsPreview;
  createdLanguages: TTranslationsCreatedLanguages;
}): string[] => {
  const addedCodes: string[] = [];
  const held = new Set(survey.languages.map(({ language }) => language.code));
  for (const language of preview.languages) {
    let workspaceLanguage: Language | undefined;
    if (language.status === "add-to-survey") workspaceLanguage = language.workspaceLanguage;
    else if (language.status === "create-in-workspace") {
      workspaceLanguage = createdLanguages.created.get(language.canonicalCode);
    }
    if (!workspaceLanguage || held.has(workspaceLanguage.code)) continue;
    survey.languages.push({ enabled: true, default: false, language: workspaceLanguage });
    held.add(workspaceLanguage.code);
    addedCodes.push(workspaceLanguage.code);
  }
  return addedCodes;
};

const applyChanges = (
  survey: TSurvey,
  changes: TTranslationsPreviewChange[],
  createdLanguages: TTranslationsCreatedLanguages
): { translations: number; source: number; skipped: number } => {
  const applied = { translations: 0, source: 0, skipped: 0 };
  // A change names its text by locator, never by the index path the preview saw: the editor's survey may
  // have moved since the file was chosen, or a save in flight may land first, and a stale index path
  // would write the cell into another text. A text the survey no longer has is skipped and counted.
  const index = indexSurveyTextsByLocator(survey);
  for (const change of changes) {
    if (createdLanguages.failedCodes.has(change.textKey)) continue;
    const text = index.byLocator.get(change.locator);
    if (!text) {
      applied.skipped += 1;
      continue;
    }
    // A language another editor created first is the workspace's copy, whose stored code may be spelled
    // differently from the preview's canonical one: write under the code the survey now holds.
    const textKey = createdLanguages.created.get(change.textKey)?.code ?? change.textKey;
    setTranslationAtPathMutable(survey, text.path, textKey, change.next, change.defaultValue);
    if (change.isSource) applied.source += 1;
    else applied.translations += 1;
  }
  return applied;
};

const NO_CREATED_LANGUAGES: TTranslationsCreatedLanguages = {
  created: new Map(),
  failedCodes: new Set(),
  issues: [],
};

/**
 * Apply a reviewed preview to the editor's current `localSurvey`. Workspace languages are created
 * beforehand (`createPreviewLanguages`), so this is synchronous and writes onto the survey the caller
 * holds now. A change whose text the survey no longer has is skipped and counted; nothing is persisted.
 */
export const applyTranslationsPreview = ({
  localSurvey,
  preview,
  includeSource,
  createdLanguages = NO_CREATED_LANGUAGES,
}: {
  localSurvey: TSurvey;
  preview: TTranslationsPreview;
  includeSource: boolean;
  createdLanguages?: TTranslationsCreatedLanguages;
}): TTranslationsApplyResult => {
  const survey = structuredClone(localSurvey);
  const issues: TTranslationsIssue[] = [...preview.issues, ...createdLanguages.issues];
  const addedCodes = addPreviewLanguages({ survey, preview, createdLanguages });

  if (addedCodes.length > 0) {
    addMultiLanguageLabels(survey, extractLanguageCodes(survey.languages));
  }

  const applied = applyChanges(
    survey,
    [...(includeSource ? preview.sourceChanges : []), ...preview.translationChanges],
    createdLanguages
  );

  // Carried-forward options copy their source's texts, translations included: bring them in line, as
  // the editor does after every change, so a translated source reaches its copies before Save. Like any
  // editor change, this also settles copies the survey had left out of sync (e.g. after an API write).
  return {
    survey: syncCarriedForwardOptions(survey, createId),
    applied: { ...applied, languagesAdded: addedCodes.length },
    issues,
  };
};
