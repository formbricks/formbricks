/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { usePreviewLanguage } from "./use-preview-language";

const language = (code: string, isDefault: boolean, enabled: boolean): TSurveyLanguage => ({
  language: {
    id: `lang${code}000000000000000000`,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    code,
    alias: null,
    workspaceId: "workspace0000000000000001",
  },
  default: isDefault,
  enabled,
});

const english = language("en", true, true);
const german = language("de", false, true);
const arabic = language("ar", false, true);
const frenchOff = language("fr", false, false);

type TProps = {
  languages: TSurveyLanguage[];
  languageCode: string;
  setLanguageCode?: (code: string) => void;
};

const renderPreviewLanguage = (initialProps: TProps) =>
  renderHook((props: TProps) => usePreviewLanguage(props), { initialProps });

describe("usePreviewLanguage", () => {
  test("lists the enabled languages and offers the selector only when there is a choice to make", () => {
    const setLanguageCode = vi.fn();
    const { result } = renderPreviewLanguage({
      languages: [english, german, frenchOff],
      languageCode: "default",
      setLanguageCode,
    });
    expect(result.current.enabledLanguages).toEqual([english, german]);
    expect(result.current.showLanguageSelector).toBe(true);

    const oneEnabled = renderPreviewLanguage({
      languages: [english, frenchOff],
      languageCode: "default",
      setLanguageCode,
    });
    expect(oneEnabled.result.current.showLanguageSelector).toBe(false);

    const noSetter = renderPreviewLanguage({ languages: [english, german], languageCode: "default" });
    expect(noSetter.result.current.showLanguageSelector).toBe(false);
  });

  test("starts on the editing language", () => {
    const { result } = renderPreviewLanguage({ languages: [english, german], languageCode: "de" });
    expect(result.current.previewLanguageCode).toBe("de");
  });

  test("the chrome's language menu moves both the editing language and the preview", () => {
    const setLanguageCode = vi.fn();
    const { result } = renderPreviewLanguage({
      languages: [english, german],
      languageCode: "default",
      setLanguageCode,
    });

    act(() => result.current.handleChromeLanguageChange("de"));

    expect(setLanguageCode).toHaveBeenCalledWith("de");
    expect(result.current.previewLanguageCode).toBe("de");
  });

  test("a switch inside the previewed survey moves the preview, not the editing language", () => {
    const setLanguageCode = vi.fn();
    const { result } = renderPreviewLanguage({
      languages: [english, german, arabic],
      languageCode: "default",
      setLanguageCode,
    });

    act(() => result.current.setActiveLanguageCode("ar"));

    expect(result.current.previewLanguageCode).toBe("ar");
    expect(setLanguageCode).not.toHaveBeenCalled();
  });

  test("picking the editing language again in the chrome after an in-survey switch brings the preview back", () => {
    const setLanguageCode = vi.fn();
    const { result } = renderPreviewLanguage({
      languages: [english, german],
      languageCode: "default",
      setLanguageCode,
    });
    act(() => result.current.setActiveLanguageCode("de"));

    // The prop already holds "default", so only the hook's own state can bring the preview back.
    act(() => result.current.handleChromeLanguageChange("default"));

    expect(result.current.previewLanguageCode).toBe("default");
  });

  test("follows the editing language when the editor changes it", () => {
    const props: TProps = { languages: [english, german, arabic], languageCode: "de" };
    const { result, rerender } = renderPreviewLanguage(props);
    act(() => result.current.setActiveLanguageCode("ar"));

    rerender({ ...props, languageCode: "default" });

    expect(result.current.previewLanguageCode).toBe("default");
  });

  test("falls back to the default language when the previewed one is disabled", () => {
    const props: TProps = { languages: [english, german, arabic], languageCode: "default" };
    const { result, rerender } = renderPreviewLanguage(props);
    act(() => result.current.setActiveLanguageCode("ar"));

    rerender({ ...props, languages: [english, german, language("ar", false, false)] });

    expect(result.current.previewLanguageCode).toBe("default");
  });
});
