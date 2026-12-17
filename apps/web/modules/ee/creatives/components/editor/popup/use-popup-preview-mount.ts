"use client";

import { type RefObject, useEffect, useRef } from "react";
import { POPUP_SURVEY_SLOT, type TPopupHandle, type TPopupView, renderPopup } from "@formbricks/creatives";
import { IS_DEVELOPMENT_BUILD } from "@/lib/env-client";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import {
  isSurveysRendererReady,
  loadSurveysScriptOnce,
} from "@/modules/ui/components/survey/load-surveys-script";
import { getSurveysScriptUrl } from "@/modules/ui/components/survey/script-url";
import type { TCreativeDevice } from "../../../lib/styling-form";
import type { TPopupPreview } from "./use-popup-editor-look";

/** The survey renderer finds its container by id; one Pop-up preview is on the page at a time. */
const SURVEY_CONTAINER_ID = "formbricks-popup-preview-survey";

/** What a visitor's presses would do on a site; the editor says it instead of doing it. */
export type TPopupPreviewActions = Readonly<{
  onActivate: () => void;
  onClose: () => void;
}>;

/**
 * Draws the Pop-up in the preview with `renderPopup`, the code the website script runs, in the structure
 * the website uses (`web-shell/src/lib/popup.ts`): the Pop-up in its shadow root, and the survey it holds
 * in a light-DOM child of the host, in the survey slot, mounted with the survey renderer embedded, in the
 * Pop-up kit's look and in preview mode, so it can be answered to its end and writes no Display and no
 * response.
 *
 * Every edit redraws the Pop-up; the survey's container moves into the new host, so a survey clicked
 * part-way keeps its place. The survey starts over only when it, its look or the appearance changes.
 */
export const usePopupPreviewMount = ({
  rootRef,
  popup,
  device,
  appearance,
  nonce,
  actions,
}: Readonly<{
  rootRef: RefObject<HTMLDivElement | null>;
  popup: TPopupPreview | null;
  device: TCreativeDevice;
  appearance: TStylingAppearance;
  nonce: string | undefined;
  actions: TPopupPreviewActions;
}>) => {
  const handlers = useRef(actions);
  const handleRef = useRef<TPopupHandle | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    handlers.current = actions;
  });

  // Keyed on content: the editor builds new objects on every render.
  const viewKey = popup ? JSON.stringify(popup.view) : null;
  useEffect(() => {
    const root = rootRef.current;
    if (!root || viewKey === null) return;
    const handle = renderPopup(JSON.parse(viewKey) as TPopupView, {
      root,
      device,
      appearance,
      nonce,
      preview: true,
      onClick: () => handlers.current.onActivate(),
      // The Pop-up stays: the author is still building it.
      onClose: () => handlers.current.onClose(),
    });
    handleRef.current = handle;
    if (containerRef.current) handle.host.append(containerRef.current);
    return () => {
      handleRef.current = null;
      handle.remove();
    };
  }, [rootRef, viewKey, device, appearance, nonce]);

  const surveyKey = popup?.survey
    ? JSON.stringify([popup.survey, popup.view.survey?.look, popup.isBrandingEnabled])
    : null;
  useEffect(() => {
    const host = handleRef.current?.host;
    if (!host || surveyKey === null) return;
    const [survey, look, isBrandingEnabled] = JSON.parse(surveyKey) as [
      TPopupPreview["survey"],
      NonNullable<TPopupView["survey"]>["look"],
      boolean,
    ];
    if (!survey) return;
    const container = document.createElement("div");
    container.id = SURVEY_CONTAINER_ID;
    container.slot = POPUP_SURVEY_SLOT;
    host.append(container);
    containerRef.current = container;
    let isCurrent = true;

    const mount = async () => {
      if (!isSurveysRendererReady()) {
        await loadSurveysScriptOnce(
          getSurveysScriptUrl(undefined, undefined),
          IS_DEVELOPMENT_BUILD ? { cache: "no-store" } : {}
        );
      }
      // Moved into the newest host meanwhile, but replaced or taken off: nothing to draw into.
      if (!isCurrent || !container.isConnected) return;
      globalThis.window.formbricksSurveys.renderSurvey({
        survey,
        styling: look.styling,
        look,
        isBrandingEnabled,
        languageCode: "default",
        appearance,
        mode: "inline",
        containerId: SURVEY_CONTAINER_ID,
        embedded: true,
        isPreviewMode: true,
        isRedirectDisabled: true,
        // The preview must not pull focus from the editor field being typed in.
        autoFocus: false,
        onClose: () => undefined,
        onFileUpload: async () => "",
      });
    };
    mount().catch((error: unknown) => console.error("The Pop-up preview could not draw its survey", error));

    return () => {
      isCurrent = false;
      // The survey bundle offers no unmount: like the website script (`removeSurveyFromPage`) and the
      // survey editor's preview, the container goes, with the survey's tree in it.
      container.remove();
      if (containerRef.current === container) containerRef.current = null;
      globalThis.window.formbricksSurveys?.removeCustomCss?.();
    };
    // The appearance is in the key of the Pop-up, which redraws first; the survey follows it.
  }, [surveyKey, appearance]);
};
