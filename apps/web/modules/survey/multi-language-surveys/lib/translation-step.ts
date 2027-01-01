import type { TFunction } from "i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { extractTranslatableStrings } from "./utils";

/** How many texts read differently in each language, for the languages where any does. */
const countChangedTranslations = (from: TSurvey, to: TSurvey, t: TFunction): Map<string, number> => {
  const before = new Map(extractTranslatableStrings(from, t).map(({ path, value }) => [path, value]));
  const counts = new Map<string, number>();
  for (const { path, value } of extractTranslatableStrings(to, t)) {
    for (const { default: isDefault, language } of to.languages) {
      if (isDefault || (before.get(path)?.[language.code] ?? "") === (value[language.code] ?? "")) continue;
      counts.set(language.code, (counts.get(language.code) ?? 0) + 1);
    }
  }
  return counts;
};

/**
 * What undoing or redoing a dialog session or an AI run changed: "Undid: 136 German translations". One
 * step can hold hundreds of texts the author can't see, so the editor says it. Null when no translation
 * changed.
 */
export const getTranslationStepMessage = (
  { action, from, to }: { action: "undo" | "redo"; from: TSurvey; to: TSurvey },
  t: TFunction,
  locale: string
): string | null => {
  const counts = countChangedTranslations(from, to, t);
  if (counts.size === 0) return null;
  const count = [...counts.values()].reduce((total, changed) => total + changed, 0);
  if (counts.size > 1) {
    return action === "undo"
      ? t("workspace.translations.undid_translations", { count })
      : t("workspace.translations.redid_translations", { count });
  }
  const [code] = counts.keys();
  const language = getLanguageLabel(code, locale) ?? code;
  return action === "undo"
    ? t("workspace.translations.undid_language_translations", { count, language })
    : t("workspace.translations.redid_language_translations", { count, language });
};
