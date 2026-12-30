import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { initReactI18next } from "react-i18next/initReactI18next";
import { TUserLocale } from "@formbricks/types/user";
import { DEFAULT_LOCALE } from "@/lib/constants";
import { getLocale } from "@/lingodotdev/language";
import { loadLocaleMessages } from "@/lingodotdev/load-locale-messages";

/**
 * The catalogues `getTranslate` needs: the requested locale and the fallback. A locale whose file
 * fails to load is left out, so its keys fall back to the default locale, as they did when i18next's
 * backend loaded the files itself.
 */
const loadResources = async (lng: string) => {
  const locales = lng === DEFAULT_LOCALE ? [lng] : [lng, DEFAULT_LOCALE];
  const loaded = await Promise.allSettled(locales.map((locale) => loadLocaleMessages(locale)));
  return Object.fromEntries(
    loaded.flatMap((result, index) =>
      result.status === "fulfilled" ? [[locales[index], { translation: result.value }]] : []
    )
  );
};

const initI18next = async (lng: string) => {
  const i18nInstance = createInstance();
  await i18nInstance
    .use(ICU)
    .use(initReactI18next)
    .init({
      lng,
      resources: await loadResources(lng),
      fallbackLng: DEFAULT_LOCALE,
      interpolation: {
        escapeValue: false,
      },
    });
  return i18nInstance;
};

export async function getTranslate(locale?: TUserLocale) {
  const resolvedLocale = locale ?? (await getLocale());

  const i18nextInstance = await initI18next(resolvedLocale);
  return i18nextInstance.getFixedT(resolvedLocale);
}
