/**
 * @vitest-environment jsdom
 */
import { mockSurvey } from "@/lib/surveyLogic/__mocks__/utils-setup";
import { renderHook } from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";
import { DEFAULT_POPUP_STYLING } from "../../../lib/popup";
import { getPopupLook } from "../../../lib/popup-look";
import type { TPopupPreview } from "./use-popup-editor-look";
import { usePopupPreviewMount } from "./use-popup-preview-mount";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("a preview keeps the survey through frame edits and releases it when the survey is removed", () => {
  const renderSurvey = vi.fn<typeof window.formbricksSurveys.renderSurvey>();
  const unmountSurvey = vi.fn();
  vi.stubGlobal("formbricksSurveys", { renderSurvey, unmountSurvey });
  const rootRef = { current: document.body.appendChild(document.createElement("div")) };
  const actions = { onActivate: vi.fn(), onClose: vi.fn() };
  const preview: TPopupPreview = {
    survey: mockSurvey,
    surveyLanguageCode: "default",
    isBrandingEnabled: true,
    view: {
      id: "preview",
      type: "popup",
      sections: [
        {
          id: "section",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items: [{ id: "item", type: "survey" }],
        },
      ],
      style: getPopupLook({ styling: DEFAULT_POPUP_STYLING, kitStyling: {}, sections: [] }).style,
      accessibleName: "Preview",
      closeOnClickOutside: false,
      survey: { surveyId: mockSurvey.id, look: { styling: {}, customCss: null } },
      destination: null,
    },
  };

  const { rerender } = renderHook(
    (popup: TPopupPreview | null) =>
      usePopupPreviewMount({
        rootRef,
        popup,
        device: "desktop",
        appearance: "light",
        nonce: undefined,
        actions,
      }),
    { initialProps: null as TPopupPreview | null }
  );
  expect(renderSurvey).not.toHaveBeenCalled();
  rerender(preview);
  expect(renderSurvey).toHaveBeenCalledWith(
    expect.objectContaining({ isPreviewMode: true, isRedirectDisabled: true })
  );
  const { containerId } = renderSurvey.mock.calls[0][0];
  assert.isDefined(containerId);
  const container = document.getElementById(containerId);
  expect(container).not.toBeNull();

  rerender({ ...preview, view: { ...preview.view, closeOnClickOutside: true } });
  expect(renderSurvey).toHaveBeenCalledTimes(1);
  expect(container?.isConnected).toBe(true);
  expect(unmountSurvey).not.toHaveBeenCalled();

  rerender(null);
  expect(unmountSurvey).toHaveBeenCalledWith(container);
  expect(container?.isConnected).toBe(false);
});
