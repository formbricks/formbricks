import { useCallback, useMemo, useState } from "react";
import type { TSurveyLanguage } from "@formbricks/types/surveys/types";
import { resolvePreviewLanguageCode } from "../lib/utils";

/**
 * The language the preview shows: what the window bar's language menu lists and marks, what every previewed
 * survey (modal and link) renders in, and what the modal's placement mirrors with.
 */
export const usePreviewLanguage = ({
  languages,
  languageCode,
  setLanguageCode,
}: Readonly<{
  languages: TSurveyLanguage[];
  /** The editor's editing language. */
  languageCode: string;
  setLanguageCode?: (code: string) => void;
}>) => {
  const enabledLanguages = useMemo(() => languages.filter((l) => l.enabled), [languages]);
  const showLanguageSelector = Boolean(setLanguageCode) && enabledLanguages.length > 1;

  // Placement mirrors with the previewed language, exactly as the shipped widget does — see
  // `mirrorPlacementForDir`.
  //
  // The input is the language the RENDERED SURVEY is actually on, not the `languageCode` prop. The
  // previewed survey carries its own language switch (`getShowLanguageSwitch` in survey.tsx gates only
  // on `showLanguageSwitch` and the enabled-language count, so it is present in preview mode too), and
  // an author who uses it changes the survey's direction without touching this prop. Keying the mirror
  // on the prop alone left an LTR survey sitting in the RTL corner on exactly that path — the
  // contradiction between preview and shipped widget this is here to remove.
  //
  // Tracked in local state rather than reported up through `setLanguageCode`: that state is the
  // editor's *editing* language and also drives the question pane (`survey-editor.tsx`), so a language
  // switch inside the preview must not retarget what the author is typing into.
  //
  // The same state is what every previewed survey (modal and link) renders in and what the chrome's
  // language selector marks as current, so the selector shows the language on screen, not the one
  // being edited.
  const [activeLanguageCode, setActiveLanguageCode] = useState(languageCode);

  // Covers the prop changes the chrome does NOT make: the editor resets its editing language to
  // "default" when the selected one stops being enabled (`survey-editor.tsx`). The chrome's own
  // clicks are handled by `handleChromeLanguageChange` below rather than here. Adjusted during render.
  const [syncedLanguageCode, setSyncedLanguageCode] = useState(languageCode);
  if (syncedLanguageCode !== languageCode) {
    setSyncedLanguageCode(languageCode);
    setActiveLanguageCode(languageCode);
  }

  // That reset only fires when the EDITING language is the one disabled, so the preview reads the
  // active language through `resolvePreviewLanguageCode`: a language picked with the in-survey switch
  // and disabled since falls back to "default", and a frame toggle never remounts the survey in it.
  const previewLanguageCode = resolvePreviewLanguageCode(activeLanguageCode, enabledLanguages);

  // Sets BOTH, because picking the language the prop already holds is a same-value setState: React
  // bails and the reset above never fires. That is exactly the "put it back after an in-survey
  // switch" click — both switches spell the default language `"default"` — so keying the reset on the
  // prop alone left the question pane on the editing language and the preview on the other one.
  const handleChromeLanguageChange = useCallback(
    (code: string) => {
      setLanguageCode?.(code);
      setActiveLanguageCode(code);
    },
    [setLanguageCode]
  );

  // Every preview, modal and link alike, is rendered behind a `previewMode === …` gate, so switching
  // between the phone and browser frames unmounts one and mounts the other — and a fresh RenderSurvey
  // seeds its language from whatever `languageCode` prop it is handed. Handing it the prop would reset
  // the survey to the editing language, dropping the author's in-survey choice on every frame toggle.
  // For the modal it was worse: `placement` still reflected the language the author had switched to,
  // sliding an Arabic card across the viewport to the LTR corner before the remounted survey reported
  // its own language back and moved it again. Seeding from the active language keeps content and
  // corner in step by construction, and carries the in-survey choice across the frame toggle.

  return {
    enabledLanguages,
    showLanguageSelector,
    previewLanguageCode,
    setActiveLanguageCode,
    handleChromeLanguageChange,
  };
};
