/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { type ReactNode, createElement } from "react";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  EditorIssuesProvider,
  EditorValidationPassProvider,
} from "@/modules/survey/editor/components/editor-issues-context";
import type { TEditorIssue } from "@/modules/survey/editor/lib/validation-issues";
import { shouldReopenSettingsCard, useSettingsCardIssues, useSettingsCardOpen } from "./use-settings-card";

describe("shouldReopenSettingsCard", () => {
  test("opens when a problem appears on the card", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: false, validationPass: 1 },
        { hasProblem: true, validationPass: 2 }
      )
    ).toBe(true);
  });

  test("opens again when a new refused attempt finds the problem still there", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: true, validationPass: 1 },
        { hasProblem: true, validationPass: 2 }
      )
    ).toBe(true);
  });

  test("stays as the author left it while the same attempt's problem stands", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: true, validationPass: 1 },
        { hasProblem: true, validationPass: 1 }
      )
    ).toBe(false);
  });

  test("does not open for an attempt that finds no problem on the card", () => {
    expect(
      shouldReopenSettingsCard(
        { hasProblem: true, validationPass: 1 },
        { hasProblem: false, validationPass: 2 }
      )
    ).toBe(false);
    expect(
      shouldReopenSettingsCard(
        { hasProblem: false, validationPass: 1 },
        { hasProblem: false, validationPass: 2 }
      )
    ).toBe(false);
  });
});

const issue = (field: string, tab: TEditorIssue["tab"] = "settings"): TEditorIssue => ({
  key: `${tab}-${field}`,
  tab,
  targetId: null,
  level: "field",
  field,
  message: `${field} needs fixing`,
  location: null,
});

describe("useSettingsCardIssues", () => {
  test("lists only the editor's issues on the given Settings card", () => {
    const issues = [issue("delay"), issue("responseLimit"), issue("triggers"), issue("delay", "elements")];
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(EditorIssuesProvider, { value: issues }, children);

    const { result } = renderHook(() => useSettingsCardIssues("trigger"), { wrapper });

    expect(result.current.map((found) => found.field)).toEqual(["delay", "triggers"]);
  });

  test("has none outside the editor", () => {
    const { result } = renderHook(() => useSettingsCardIssues("response"));
    expect(result.current).toEqual([]);
  });
});

describe("useSettingsCardOpen", () => {
  type TProps = { initialOpen: boolean; hasProblem: boolean; pass: number; surveyType?: TSurvey["type"] };

  // The validation pass comes from the editor's provider; `rerender` moves it along with the props.
  const renderCard = (initialProps: TProps) => {
    let pass = initialProps.pass;
    const hook = renderHook(
      ({ initialOpen, hasProblem, surveyType }: TProps) =>
        useSettingsCardOpen(initialOpen, hasProblem, surveyType),
      {
        initialProps,
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(EditorValidationPassProvider, { value: pass }, children),
      }
    );
    const rerender = (props: TProps) => {
      pass = props.pass;
      hook.rerender(props);
    };
    return { result: hook.result, rerender };
  };

  test("starts open when asked to, or when the card mounts with a problem", () => {
    expect(renderCard({ initialOpen: true, hasProblem: false, pass: 0 }).result.current[0]).toBe(true);
    expect(renderCard({ initialOpen: false, hasProblem: true, pass: 0 }).result.current[0]).toBe(true);
    expect(renderCard({ initialOpen: false, hasProblem: false, pass: 0 }).result.current[0]).toBe(false);
  });

  test("opens a folded card when a problem appears on it", () => {
    const { result, rerender } = renderCard({ initialOpen: false, hasProblem: false, pass: 0 });

    rerender({ initialOpen: false, hasProblem: true, pass: 1 });

    expect(result.current[0]).toBe(true);
  });

  test("a card folded by hand stays folded until the next refused attempt still finds its problem", () => {
    const { result, rerender } = renderCard({ initialOpen: false, hasProblem: true, pass: 1 });
    act(() => result.current[1](false));

    rerender({ initialOpen: false, hasProblem: true, pass: 1 });
    expect(result.current[0]).toBe(false);

    rerender({ initialOpen: false, hasProblem: true, pass: 2 });
    expect(result.current[0]).toBe(true);
  });

  test("a refused attempt that finds no problem on the card leaves it folded", () => {
    const { result, rerender } = renderCard({ initialOpen: false, hasProblem: false, pass: 1 });

    rerender({ initialOpen: false, hasProblem: false, pass: 2 });

    expect(result.current[0]).toBe(false);
  });

  test("an app-only card folds when the survey becomes a link survey", () => {
    const { result, rerender } = renderCard({
      initialOpen: true,
      hasProblem: false,
      pass: 0,
      surveyType: "app",
    });

    rerender({ initialOpen: true, hasProblem: false, pass: 0, surveyType: "link" });
    expect(result.current[0]).toBe(false);

    act(() => result.current[1](true));
    rerender({ initialOpen: true, hasProblem: false, pass: 0, surveyType: "app" });
    expect(result.current[0]).toBe(true);
  });
});
