/**
 * @vitest-environment jsdom
 */
import { createSurvey } from "../lib/__mocks__/utils-fixtures";
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { useSurveyLanguages } from "./use-survey-languages";
import { useSurveyTranslationRun } from "./use-survey-translation-run";

type TAnswer = { translations: Record<string, string> };
const translateTexts = vi.hoisted(() => vi.fn<() => Promise<TAnswer>>());
vi.mock("@/modules/ee/ai-translation/lib/api-client", () => ({ translateTexts }));
vi.mock("react-hot-toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

const HEADLINE = "blocks.0.elements.0.headline";
const GERMAN = { code: "de-DE", name: "German" };

const makeSurvey = (german: string): TSurvey =>
  createSurvey({
    languages: [
      { default: true, enabled: true, language: { code: "en-US" } },
      { default: false, enabled: true, language: { code: "de-DE" } },
    ],
    blocks: [
      {
        id: "block-1",
        name: "Block 1",
        elements: [
          {
            id: "q1",
            type: TSurveyElementTypeEnum.OpenText,
            headline: { default: "How are you?", "de-DE": german },
            required: true,
          },
        ],
      },
    ],
  });

const setIsGrouped = vi.fn<(isGrouped: boolean) => void>();
const onRequestClosed = vi.fn<() => void>();
const setHasIncompleteTranslations = vi.fn<(has: boolean) => void>();
const noop = () => undefined;

/** The Language tab's hooks, wired to a survey in state as the editor holds it. */
const renderLanguageTab = (initial: TSurvey) =>
  renderHook(
    ({ isWritePending, requestedCode }: { isWritePending: boolean; requestedCode: string | null }) => {
      const [survey, setSurvey] = useState(initial);
      const languages = useSurveyLanguages({
        localSurvey: survey,
        persistedSurvey: initial,
        responseCount: 0,
        setLocalSurvey: setSurvey,
        startUndoStep: noop,
        workspaceLanguages: [],
        locale: "en-US",
        setHasIncompleteTranslations,
      });
      const translation = useSurveyTranslationRun({
        workspaceId: "w1",
        defaultLanguageCode: "en-US",
        texts: languages.translationTexts,
        setLocalSurvey: setSurvey,
        isWritePending,
        setIsGrouped,
        requestedCode,
        onRequestClosed,
      });
      return { survey, setSurvey, languages, ...translation };
    },
    { initialProps: { isWritePending: false, requestedCode: null as string | null } }
  );

type TTab = ReturnType<typeof renderLanguageTab>;
const german = ({ result }: TTab) => result.current.survey.blocks[0].elements[0].headline["de-DE"];
const codes = ({ result }: TTab) => result.current.survey.languages.map(({ language }) => language.code);

/** Starts a run whose answer arrives when the returned function is called. */
const startRun = (tab: TTab) => {
  let answer: (value: TAnswer) => void = noop;
  translateTexts.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  act(() => void tab.result.current.run.translateOne(GERMAN));
  return () =>
    act(() => {
      answer({ translations: { [HEADLINE]: "Wie geht's?" } });
      return Promise.resolve();
    });
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useSurveyTranslationRun", () => {
  test("an AI run is one undo step, from its start until its last text is written", async () => {
    const tab = renderLanguageTab(makeSurvey(""));
    expect(setIsGrouped).toHaveBeenLastCalledWith(false);

    const answer = startRun(tab);
    expect(setIsGrouped).toHaveBeenLastCalledWith(true);

    await answer();
    expect(german(tab)).toBe("Wie geht's?");
    expect(setIsGrouped).toHaveBeenLastCalledWith(false);
  });

  test("a dialog session is one undo step, also when a run inside it ends", async () => {
    const tab = renderLanguageTab(makeSurvey(""));
    act(() => tab.result.current.openDialog("de-DE"));
    await startRun(tab)();
    expect(setIsGrouped).toHaveBeenLastCalledWith(true);

    act(() => tab.result.current.closeDialog());
    expect(setIsGrouped).toHaveBeenLastCalledWith(false);
  });

  test("an answer that arrives during a save is written once the saved survey is in", async () => {
    const tab = renderLanguageTab(makeSurvey(""));
    const answer = startRun(tab);
    tab.rerender({ isWritePending: true, requestedCode: null });
    await answer();
    expect(german(tab)).toBe("");

    // The save's response replaces the survey: anything written before it would be gone.
    act(() => tab.result.current.setSurvey(makeSurvey("")));
    await act(() => {
      tab.rerender({ isWritePending: false, requestedCode: null });
      return Promise.resolve();
    });
    expect(german(tab)).toBe("Wie geht's?");
  });
});

describe("opening translations from the error list", () => {
  test("opens the requested language as one undo step and hands the request back when it closes", () => {
    const tab = renderLanguageTab(makeSurvey(""));
    tab.rerender({ isWritePending: false, requestedCode: "de-DE" });
    expect(tab.result.current.openCode).toBe("de-DE");
    expect(setIsGrouped).toHaveBeenLastCalledWith(true);

    act(() => tab.result.current.closeDialog());
    expect(onRequestClosed).toHaveBeenCalledTimes(1);
  });
});

describe("the tab's warning icon", () => {
  test("is about shown languages only", () => {
    const tab = renderLanguageTab(makeSurvey(""));
    expect(setHasIncompleteTranslations).toHaveBeenLastCalledWith(true);
    act(() => tab.result.current.languages.handleShownChange("de-DE", false));
    expect(setHasIncompleteTranslations).toHaveBeenLastCalledWith(false);
  });
});

describe("removing a language", () => {
  test("asks before it deletes a translation", () => {
    const tab = renderLanguageTab(makeSurvey("Wie geht's?"));
    act(() => tab.result.current.languages.handleRemoveLanguage("de-DE"));
    expect(codes(tab)).toEqual(["en-US", "de-DE"]);
    expect(german(tab)).toBe("Wie geht's?");

    expect(tab.result.current.languages.confirmationModalInfo.open).toBe(true);
    act(() => tab.result.current.languages.confirmationModalInfo.onConfirm());
    expect(codes(tab)).toEqual(["en-US"]);
    expect(german(tab)).toBeUndefined();
  });

  test("is locked with a reason once the stored survey is active and holds its option texts", () => {
    const options = (status: TSurvey["status"]): TSurvey => {
      const survey = makeSurvey("Wie geht's?");
      Object.assign(survey, { status });
      Object.assign(survey.blocks[0].elements[0], {
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        choices: [{ id: "c1", label: { default: "Good", "de-DE": "Gut" } }],
      });
      return survey;
    };
    const reasonFor = (status: TSurvey["status"]) =>
      renderLanguageTab(options(status)).result.current.languages.getRemoveLockedReason("de-DE");
    expect(reasonFor("inProgress")).toBe("workspace.surveys.edit.remove_language_locked");
    expect(reasonFor("draft")).toBeUndefined();
  });

  test("needs no confirmation when nothing is translated", () => {
    const tab = renderLanguageTab(makeSurvey(""));
    act(() => tab.result.current.languages.handleRemoveLanguage("de-DE"));
    expect(tab.result.current.languages.confirmationModalInfo.open).toBe(false);
    expect(codes(tab)).toEqual(["en-US"]);
  });
});
