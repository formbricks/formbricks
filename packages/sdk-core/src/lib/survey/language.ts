import type { TVisitorLanguage } from "@formbricks/creatives";
import {
  type TMatchableSurveyLanguage,
  resolveSurveyLanguage,
} from "@formbricks/i18n-utils/survey-language-match";

/**
 * Which language an app survey opens in, and whether the visitor's language skips it (ENG-4003). SDK
 * Core imports the shared matcher itself, in both builds (ENG-7620 #16). The old JS Core took it from
 * the loaded renderer bundle, a browser global SDK Core cannot reach, and fell back to exact matching
 * for a renderer without one.
 *
 * The survey's language never overwrites the user's: nothing here writes to the user state.
 */

/** The language an app survey renders in for this visitor, or `null` to skip it. One language needs no matching. */
export const chooseSurveyLanguage = (
  {
    languages = [],
    autoSelectLanguage,
  }: { languages?: readonly TMatchableSurveyLanguage[]; autoSelectLanguage?: boolean | null },
  visitor: TVisitorLanguage
): string | null =>
  languages.length <= 1
    ? "default"
    : resolveSurveyLanguage({
        languages,
        explicitLanguage: visitor.explicit,
        // Web only: mobile shells pass no preferred languages, so `autoSelectLanguage` does nothing there.
        browserLanguages: autoSelectLanguage ? visitor.browser : [],
        autoSelectLanguage,
        unmatchedExplicitLanguage: "skip",
      });
