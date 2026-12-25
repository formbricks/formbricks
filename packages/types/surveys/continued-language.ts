import type { TSurvey } from "./types";

/**
 * The language the survey continues in: the one the response was started in, because choice answers are
 * stored as that language's labels, even when the link names another. The survey's default language is
 * the renderer's `"default"`. A language the survey no longer offers keeps `fallback`, the page's own. The link
 * page uses it too, for the answers a new click in an email embed brings.
 */
export const getContinuedLanguage = (
  survey: Pick<TSurvey, "languages">,
  language: string | null,
  fallback: string
): string => {
  if (!language) return fallback;
  if (language === "default") return "default";
  const surveyLanguage = survey.languages.find((candidate) => candidate.language.code === language);
  if (!surveyLanguage) return survey.languages.length === 0 ? "default" : fallback;
  if (surveyLanguage.default) return "default";
  return surveyLanguage.enabled ? language : fallback;
};
