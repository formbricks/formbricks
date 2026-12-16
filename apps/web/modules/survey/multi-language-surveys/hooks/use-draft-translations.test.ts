/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { type TranslatableString } from "../lib/types";
import { useDraftTranslations } from "./use-draft-translations";

const translatableString = (path: string, value: Record<string, string>): TranslatableString => ({
  path,
  displayId: "1",
  fieldLabel: "Headline",
  value: { default: `${path} in English`, ...value },
  isRichText: false,
  elementId: "q1",
});

// What `extractTranslatableStrings` gives for the survey as stored: nothing translated into Arabic yet.
const surveyStrings = () => [
  translatableString("headline", {}),
  translatableString("subheader", { de: "Untertitel" }),
];

type THookProps = { open: boolean; strings: TranslatableString[]; languageCode: string };

const renderDrafts = (initialProps: THookProps) =>
  renderHook((props: THookProps) => useDraftTranslations(props), { initialProps });

describe("useDraftTranslations", () => {
  test("opening the modal fills each draft with the translation the survey holds", () => {
    const { result } = renderDrafts({ open: true, strings: surveyStrings(), languageCode: "de" });

    expect(result.current[0]).toEqual({ headline: "", subheader: "Untertitel" });
  });

  test("drafts survive the editor handing over a new survey object while the modal is open (ENG-8257)", () => {
    const { result, rerender } = renderDrafts({ open: true, strings: surveyStrings(), languageCode: "ar" });
    // Translate with AI answered.
    act(() => result.current[1]((drafts) => ({ ...drafts, headline: "مرحبا", subheader: "عنوان فرعي" })));

    // The draft autosave adopted the private segment: same strings, new objects.
    rerender({ open: true, strings: surveyStrings(), languageCode: "ar" });

    expect(result.current[0]).toEqual({ headline: "مرحبا", subheader: "عنوان فرعي" });
  });

  test("a string the survey gains while the modal is open gets a draft, and the others are kept", () => {
    const { result, rerender } = renderDrafts({ open: true, strings: surveyStrings(), languageCode: "ar" });
    act(() => result.current[1]((drafts) => ({ ...drafts, headline: "مرحبا" })));

    rerender({
      open: true,
      strings: [...surveyStrings(), translatableString("button", { ar: "التالي" })],
      languageCode: "ar",
    });

    expect(result.current[0]).toEqual({ headline: "مرحبا", subheader: "", button: "التالي" });
  });

  test("reopening the modal starts again from the survey, dropping drafts that were never saved", () => {
    const { result, rerender } = renderDrafts({ open: true, strings: surveyStrings(), languageCode: "ar" });
    act(() => result.current[1]((drafts) => ({ ...drafts, headline: "مرحبا" })));

    rerender({ open: false, strings: surveyStrings(), languageCode: "ar" });
    rerender({ open: true, strings: surveyStrings(), languageCode: "ar" });

    expect(result.current[0]).toEqual({ headline: "", subheader: "" });
  });

  test("switching the modal to another language fills the drafts for that language", () => {
    const { result, rerender } = renderDrafts({ open: true, strings: surveyStrings(), languageCode: "ar" });
    act(() => result.current[1]((drafts) => ({ ...drafts, subheader: "عنوان فرعي" })));

    rerender({ open: true, strings: surveyStrings(), languageCode: "de" });

    expect(result.current[0]).toEqual({ headline: "", subheader: "Untertitel" });
  });
});
