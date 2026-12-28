"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { I18N_NAMESPACE } from "@/lingodotdev/create-i18n";
import { loadLinkSurveyLocaleMessages } from "@/lingodotdev/load-link-survey-locale-messages";

type TAppI18n = ReturnType<typeof useTranslation>["i18n"];

/**
 * The request this hook last made to i18next, until it settles. Module-level because i18next is one
 * singleton: a gate and the survey behind it supersede each other's switches too. Tracked by identity,
 * not by locale: two requests for the same locale can share one pending subset load, and the cancelled
 * one must not stand down the latest.
 */
let requestInFlight: { locale: string } | undefined;

/**
 * Switch i18next to `language` on its link-survey subset. A switch overtaken before it reaches i18next —
 * by this caller's next locale, or another caller's switch, while a subset loads or fails to — is
 * dropped, so the language last asked for wins (ENG-3170).
 */
const switchToLinkSurveyLocale = async (
  i18nInstance: TAppI18n,
  language: string,
  isWanted: () => boolean
): Promise<void> => {
  if (!i18nInstance.hasResourceBundle(language, I18N_NAMESPACE)) {
    const messages = await loadLinkSurveyLocaleMessages(language);
    if (!i18nInstance.hasResourceBundle(language, I18N_NAMESPACE)) {
      i18nInstance.addResourceBundle(language, I18N_NAMESPACE, messages);
    }
  }
  // Checked whether or not anything loaded: the en-US fallback runs after a failed load, which is time
  // enough for another caller's switch to have landed.
  if (!isWanted()) return;
  await i18nInstance.changeLanguage(language);
};

/**
 * Switches the app's i18n language for a link survey, and reports when that language is live.
 *
 * The i18n instance is initialised once in the root layout from the Accept-Language locale, which is
 * the right default for a respondent who asked for nothing. A link survey knows better: it also knows
 * the language the respondent asked for, so every screen in the flow — the gates as much as the survey
 * — re-points i18n at the locale resolved for it.
 *
 * Re-pointing it is asynchronous (the locale bundle is fetched), so a caller whose whole surface is
 * translated chrome — a gate screen — holds its first paint on the returned flag rather than painting
 * once in the root locale and again in the resolved one. It starts `true` in the common case where
 * i18n already sits on the requested locale, so nothing waits when the link asked for nothing.
 *
 * Once the first requested locale is live the flag stays `true`: a later switch (the in-survey
 * language picker) re-points i18n without blanking the screen behind it.
 *
 * The bundle it fetches is the locale's link-survey subset, not the whole web-app locale (ENG-3376):
 * a link page renders a few dozen keys, so it loads only those. The subset goes into i18next before the
 * switch, so the app instance's own `changeLanguage` (`createI18n`) finds the locale loaded and skips
 * its full-file import. A locale already loaded in full (the root layout's) is used as it is.
 *
 * @param locale The locale to translate in, already resolved by the caller
 * @returns Whether a locale has been applied, so a gate screen can wait for it
 */
export const useAppLocale = (locale: string): boolean => {
  const { i18n } = useTranslation();

  // The effect below applies the locale THIS caller asked for, so it is keyed on that request alone.
  // `i18n` cannot be a dependency: react-i18next hands back a fresh wrapper object on every language
  // change, so an effect keyed on it re-fires on switches this caller never asked for and re-applies
  // its own (by then stale) locale. Two callers alive at once — a PIN gate holding its server-resolved
  // gate locale, and the survey behind it following the in-survey language picker — then overwrite each
  // other's language forever, until React gives up with "Maximum update depth exceeded" and the
  // respondent lands on the app's error boundary (ENG-3160). The instance itself is the singleton the
  // root layout initialised; only its identity churns, so it is kept in a ref instead. Declared above
  // the effect that reads it, so a commit that changes both lands the new instance first.
  const i18nRef = useRef(i18n);
  useEffect(() => {
    i18nRef.current = i18n;
  }, [i18n]);

  const [isLocaleReady, setIsLocaleReady] = useState(() => i18n.language === locale);

  useEffect(() => {
    const i18nInstance = i18nRef.current;

    // Already on the locale is only "nothing to do" while no other switch is still loading: i18next
    // applies a requested language once its bundle arrives unless a later `changeLanguage` call
    // superseded it, so skipping the call here lets an abandoned switch land after all (ENG-3170).
    if (
      i18nInstance.language === locale &&
      (requestInFlight === undefined || requestInFlight.locale === locale)
    ) {
      setIsLocaleReady(true);
      return undefined;
    }

    let isCurrent = true;
    const applyLocale = async () => {
      const request = { locale };
      requestInFlight = request;
      const isWanted = () => isCurrent && requestInFlight === request;
      try {
        await switchToLinkSurveyLocale(i18nInstance, locale, isWanted);
      } catch {
        // A locale with no bundle would otherwise leave the UI on the previous language mid-render.
        // A superseded request must not fall back over the switch that replaced it.
        if (isCurrent) {
          await switchToLinkSurveyLocale(i18nInstance, "en-US", isWanted).catch(() => undefined);
        }
      } finally {
        if (requestInFlight === request) requestInFlight = undefined;
        // Settled either way: a caller waiting on this must not be left with nothing to paint.
        if (isCurrent) setIsLocaleReady(true);
      }
    };

    void applyLocale();

    return () => {
      isCurrent = false;
    };
  }, [locale]);

  return isLocaleReady;
};
