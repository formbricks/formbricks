import type { Language } from "@formbricks/database/prisma-browser";
import type { TUnlockedOptionText } from "@formbricks/types/surveys/published-lock";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import type {
  TTranslationsLanguageColumn,
  TTranslationsPreviewRead,
  TTranslationsSanitizedRow,
} from "@/modules/survey/translations-excel/types";
import { buildTranslationsPreview } from "../preview";

/** Shared builders for the translations preview and apply tests (ENG-4009). */

export const t = createIcuTranslate("en-US");
export const SURVEY = EVERY_TEXT_SURVEY;
export const TRUNCATED = t("workspace.surveys.export.excel.truncated");

export const headlineOf = (survey: TSurvey): Record<string, string> => {
  const element = survey.blocks[0]?.elements[0];
  if (!element) throw new Error("fixture element missing");
  return (element as unknown as { headline: Record<string, string> }).headline;
};

export const languageOf = (code: string): Language => ({
  id: `lang-${code}`,
  code,
  alias: null,
  workspaceId: SURVEY.workspaceId,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

export const columns = (
  codes: { code: string; isDefault?: boolean; canonical?: string }[]
): TTranslationsLanguageColumn[] =>
  codes.map(({ code, isDefault = false, canonical = code }, index) => ({
    code,
    canonicalCode: canonical,
    header: isDefault ? `${code} — default` : code,
    column: index + 1,
    isDefault,
  }));

export const row = (
  locator: string,
  cells: Record<string, { raw: string; value?: string }>,
  rowNumber = 2
): TTranslationsSanitizedRow => ({ row: rowNumber, locator, cells });

export const readOf = (
  rows: TTranslationsSanitizedRow[],
  languages = columns([
    { code: "en", isDefault: true, canonical: "en-US" },
    { code: "de", canonical: "de-DE" },
  ])
): TTranslationsPreviewRead => ({
  languages,
  rows,
  info: null,
  issues: [],
  truncatedSuffix: TRUNCATED,
  fallbackDefault: "Please specify",
});

export const previewOf = (
  read: TTranslationsPreviewRead,
  {
    localSurvey = SURVEY,
    persistedSurvey = SURVEY,
    workspaceLanguages = [] as Language[],
    canManageWorkspace = false,
    fallbackDefault = "Please specify",
    includeSource = false,
    unlockedOptionTexts = [] as TUnlockedOptionText[],
  }: {
    localSurvey?: TSurvey;
    persistedSurvey?: TSurvey;
    workspaceLanguages?: Language[];
    canManageWorkspace?: boolean;
    fallbackDefault?: string;
    includeSource?: boolean;
    unlockedOptionTexts?: TUnlockedOptionText[];
  } = {}
) =>
  buildTranslationsPreview({
    t,
    localSurvey,
    persistedSurvey,
    read,
    workspaceLanguages,
    canManageWorkspace,
    fallbackDefault,
    includeSource,
    unlockedOptionTexts,
  });
