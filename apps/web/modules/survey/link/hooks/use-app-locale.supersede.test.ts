/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { type i18n as I18n, createInstance } from "i18next";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { useAppLocale } from "./use-app-locale";

/**
 * A switch superseded before its locale bundle loads (ENG-3170). This is a race between the hook and
 * i18next, so it runs against a REAL instance rather than a model of one: `changeLanguage` applies a
 * language once called, unless a later `changeLanguage` call has been made since. The hook fetches the
 * locale's link-survey subset first (ENG-8008); the loader hands every subset out through a promise the
 * test resolves, which is what lets a test hold one locale's bundle in flight while the respondent
 * picks another.
 */
const pendingBundles = new Map<string, () => void>();
const failBundles = new Map<string, () => void>();
// Like the real loader, a locale's load is shared while it is in flight and dropped once it fails.
const bundlesInFlight = new Map<string, Promise<unknown>>();

vi.mock("@/lingodotdev/load-link-survey-locale-messages", () => ({
  loadLinkSurveyLocaleMessages: (language: string) => {
    const inFlight = bundlesInFlight.get(language);
    if (inFlight) return inFlight;
    const load = new Promise((resolve, reject) => {
      pendingBundles.set(language, () => resolve({ greeting: language }));
      failBundles.set(language, () => {
        bundlesInFlight.delete(language);
        reject(new Error(`no subset for ${language}`));
      });
    });
    bundlesInFlight.set(language, load);
    return load;
  },
}));

const createI18n = async () => {
  const instance = createInstance();
  // The root locale's bundle is already loaded by the time any survey renders.
  await instance.init({
    lng: "en-US",
    fallbackLng: false,
    resources: { "en-US": { translation: { greeting: "en-US" } } },
  });
  return instance;
};

let i18n: I18n;

/** The hook asks for a bundle from its effect, after the render that requested the locale. */
const waitForBundleRequest = (language: string) =>
  waitFor(() => {
    expect(pendingBundles.has(language)).toBe(true);
  });

const loadBundle = async (language: string) => {
  const load = pendingBundles.get(language);
  if (!load) throw new Error(`no ${language} bundle was requested`);
  pendingBundles.delete(language);
  await act(() => Promise.resolve(load()));
};

vi.mock("react-i18next", () => ({
  useTranslation: () => {
    // Re-render on every language change, as react-i18next does.
    useSyncExternalStore(
      (notify: () => void) => {
        i18n.on("languageChanged", notify);
        return () => i18n.off("languageChanged", notify);
      },
      () => i18n.language,
      () => i18n.language
    );
    return { i18n };
  },
}));

const failBundle = async (language: string) => {
  const fail = failBundles.get(language);
  if (!fail) throw new Error(`no ${language} bundle was requested`);
  failBundles.delete(language);
  await act(() => Promise.resolve(fail()));
};

beforeEach(async () => {
  pendingBundles.clear();
  failBundles.clear();
  bundlesInFlight.clear();
  i18n = await createI18n();
});

describe("useAppLocale when a switch is superseded before its bundle loads", () => {
  test("switching back to the current language cancels the abandoned switch", async () => {
    const { rerender } = renderHook(({ locale }) => useAppLocale(locale), {
      initialProps: { locale: "en-US" },
    });

    // The respondent picks Deutsch; its bundle is still downloading…
    rerender({ locale: "de-DE" });
    await waitForBundleRequest("de-DE");
    expect(i18n.language).toBe("en-US");

    // …so they change their mind and pick English again.
    rerender({ locale: "en-US" });
    await act(async () => {});

    // The German bundle arrives late. Nothing on screen asks for German any more.
    await loadBundle("de-DE");

    expect(i18n.language).toBe("en-US");
  });

  test("a later switch to a third language wins whichever bundle lands first", async () => {
    const { rerender } = renderHook(({ locale }) => useAppLocale(locale), {
      initialProps: { locale: "en-US" },
    });

    rerender({ locale: "de-DE" });
    await waitForBundleRequest("de-DE");
    rerender({ locale: "fr-FR" });
    await waitForBundleRequest("fr-FR");

    await loadBundle("fr-FR");
    await loadBundle("de-DE");

    expect(i18n.language).toBe("fr-FR");
  });

  test("a failed switch overtaken by another caller does not fall back over that caller's locale", async () => {
    // A gate asks for a locale with no subset; before that load fails, the survey behind it switches
    // to French and lands. The gate's en-US fallback belongs to a request nobody wants any more, and en-US
    // is already loaded, so nothing but the hook stands between it and i18next.
    renderHook(() => useAppLocale("he"));
    await waitForBundleRequest("he");

    renderHook(() => useAppLocale("fr-FR"));
    await waitForBundleRequest("fr-FR");
    await loadBundle("fr-FR");
    expect(i18n.language).toBe("fr-FR");

    await failBundle("he");
    await act(async () => {});

    expect(i18n.language).toBe("fr-FR");
  });

  test("a cancelled request for the same locale does not take the latest request's fallback away", async () => {
    // Deutsch, then back to French, then Deutsch again while the first German load is still pending:
    // both German requests wait on the one shared load. When it fails, only the cancelled one may
    // stand down; the latest still falls back to en-US rather than leaving French on screen.
    const { rerender } = renderHook(({ locale }) => useAppLocale(locale), {
      initialProps: { locale: "en-US" },
    });
    rerender({ locale: "fr-FR" });
    await waitForBundleRequest("fr-FR");
    await loadBundle("fr-FR");
    expect(i18n.language).toBe("fr-FR");

    rerender({ locale: "de-DE" });
    await waitForBundleRequest("de-DE");
    rerender({ locale: "fr-FR" });
    await act(async () => {});
    rerender({ locale: "de-DE" });
    await act(async () => {});

    await failBundle("de-DE");
    await act(async () => {});

    expect(i18n.language).toBe("en-US");
  });
});
