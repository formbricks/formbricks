import {
  POPUP_ROOT_CLASS,
  POPUP_SURVEY_SLOT,
  type TPopupHandle,
  type TPopupView,
} from "@formbricks/creatives";
import type { TSurveyProps, TWebToCore } from "@formbricks/sdk-core/web";
import { resolveCreativeAppearance } from "@/lib/creatives";
import { log } from "@/lib/logger";
import { loadPopupDrawing } from "@/lib/popup-drawing";
import { loadRenderer, setRendererAppearance } from "@/lib/renderer";
import { type TSurveyAnswer, getSurveyAnswerCallbacks, loadSurveyRenderer } from "@/lib/survey-display";

/**
 * Drawing the Pop-up SDK Core shows (`popup.show`, spec 7, ADR 0107). `renderPopup`, loaded with the rest
 * of the drawing code on first use (`popup-drawing.ts`, ADR 0110), draws it in its own shadow root; the survey it holds is mounted in the page's DOM as a child of the Pop-up's host, in the
 * survey slot, because the survey's CSS is document-global and scoped by `#fbjs`. The shell waits for the
 * drawing code, the Pop-up's images (3 s at most) and the survey renderer before showing it, and answers with
 * `popup.shown`, `popup.click`, `popup.closed`, and for the survey the answers a `survey.show` gets.
 */

/** The renderer finds its container by id; one Pop-up is on a page at a time. */
const SURVEY_CONTAINER_ID = "formbricks-popup-survey";

type TPopupAnswer = Extract<
  TWebToCore,
  { type: "popup.shown" | "popup.click" | "popup.closed" | "popup.language" }
>;

interface TShownPopup {
  /** The held survey's show, `null` without a survey. */
  showId: string | null;
  handle: TPopupHandle | null;
  /** The survey's appearance, kept up to date by `survey.update` while the renderer loads. */
  appearance: string;
}

/** A new card of the survey starts at its top: the Pop-up scrolls back to it when it is above the view. */
const scrollToSurvey = (host: HTMLElement, container: HTMLElement): void => {
  const scroller = host.shadowRoot?.querySelector<HTMLElement>(`.${POPUP_ROOT_CLASS}>div`);
  if (!scroller) return;
  const offset = container.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  if (offset < 0) scroller.scrollTop += offset;
};

/**
 * `getAppUrl` is the Formbricks server the drawing code is loaded from: the one setup named, `undefined`
 * before setup.
 */
export const createPopupDisplay = (
  answer: (message: TPopupAnswer | TSurveyAnswer) => void,
  getAppUrl: () => string | undefined
) => {
  /** The drawing code with the Pop-up's images loaded: what both `prepare` and `show` wait for. */
  const loadDrawing = async (view: TPopupView) => {
    const drawing = await loadPopupDrawing(getAppUrl());
    await drawing.loadPopupImages(view);
    return drawing;
  };

  let current: TShownPopup | null = null;

  /**
   * Takes the Pop-up off the page, survey and its custom CSS included. The survey is unmounted first, so
   * its listeners go with it: a detached survey's Ctrl/Cmd+Enter could still submit.
   */
  const takeOff = (): void => {
    const shown = current;
    current = null;
    const renderer = shown?.showId ? window.formbricksSurveys : undefined;
    const container = document.getElementById(SURVEY_CONTAINER_ID);
    if (container) renderer?.unmountSurvey?.(container);
    shown?.handle?.remove();
    renderer?.removeCustomCss?.();
  };

  const mountSurvey = (
    host: HTMLElement,
    renderer: Awaited<ReturnType<typeof loadRenderer>>,
    { id, props }: { id: string; props: TSurveyProps },
    view: TPopupView,
    appearance: string
  ): void => {
    const container = document.createElement("div");
    container.id = SURVEY_CONTAINER_ID;
    container.slot = POPUP_SURVEY_SLOT;
    host.append(container);
    let isFirstCard = true;
    renderer.renderSurvey({
      ...props,
      ...getSurveyAnswerCallbacks(id, props, answer),
      appearance,
      mode: "inline",
      containerId: SURVEY_CONTAINER_ID,
      embedded: true,
      look: view.survey?.look,
      // The Pop-up takes the focus as it opens; the survey must not pull it to its first field.
      autoFocus: false,
      // Embedded, the survey never closes itself: the Pop-up's X does, and SDK Core on its end.
      onClose: () => undefined,
      onPageChange: () => {
        if (!isFirstCard) scrollToSurvey(host, container);
        isFirstCard = false;
      },
      // The visitor's language switch: SDK Core answers with the Pop-up's own texts in it (`translate`).
      onLanguageChange: (language: string) => answer({ type: "popup.language", id: view.id, language }),
    });
  };

  /** `popup.show`. One that can't be shown (its renderer did not load) answers `popup.closed` unshown. */
  const show = async (
    view: TPopupView,
    survey: { id: string; props: TSurveyProps } | null
  ): Promise<void> => {
    takeOff();
    const shown: TShownPopup = {
      showId: survey?.id ?? null,
      handle: null,
      appearance: survey?.props.appearance ?? "",
    };
    current = shown;
    const fail = (error: unknown): void => {
      log("error", `Pop-up "${view.id}" could not be shown: ${String(error)}`);
      if (current !== shown) return;
      takeOff();
      answer({ type: "popup.closed", id: view.id });
    };

    let renderer: Awaited<ReturnType<typeof loadRenderer>> | null;
    let drawing: Awaited<ReturnType<typeof loadDrawing>>;
    try {
      [renderer, drawing] = await Promise.all([
        survey ? loadSurveyRenderer(survey.props) : null,
        loadDrawing(view),
      ]);
    } catch (error) {
      fail(error);
      return;
    }
    // SDK Core took it back (a creative's press, logout) while it loaded.
    if (current !== shown) return;

    try {
      const handle = drawing.renderPopup(view, {
        nonce: window.__formbricksNonce,
        appearance: resolveCreativeAppearance(),
        onClick: () => answer({ type: "popup.click", id: view.id }),
        onClose: () => {
          if (current !== shown) return;
          takeOff();
          answer({ type: "popup.closed", id: view.id });
        },
      });
      shown.handle = handle;
      if (survey && renderer && view.survey) {
        mountSurvey(handle.host, renderer, survey, view, shown.appearance);
      }
      answer({ type: "popup.shown", id: view.id });
    } catch (error) {
      fail(error);
    }
  };

  return {
    /** `popup.prepare`: a Pop-up waits out its delay, so its drawing code and images load meanwhile. */
    prepare: (view: TPopupView): void => {
      loadDrawing(view).catch(() => undefined);
    },
    show,
    /** `popup.close`, or `survey.close` for its survey (logout): SDK Core expects no answer. */
    close: (showId?: string): void => {
      if (showId === undefined || current?.showId === showId) takeOff();
    },
    /** `survey.update` for its survey: `setAppearance()` switches the survey in place. */
    update: (showId: string, appearance: string): void => {
      if (current?.showId !== showId) return;
      current.appearance = appearance;
      setRendererAppearance(appearance);
    },
    /**
     * `popup.update`: the Pop-up's own texts in the language its survey switched to, redrawn in place. A
     * drawing file older than this shell can't (ADR 0110): its texts stay.
     */
    translate: (view: TPopupView): void => {
      if (current?.handle?.host.dataset.formbricksCreative === view.id) current.handle.update?.(view);
    },
    /** The creatives' appearance changed: the Pop-up's frame switches in place, keeping the survey. */
    redraw: (): void => {
      const dialog = current?.handle?.host.shadowRoot?.querySelector<HTMLElement>(`.${POPUP_ROOT_CLASS}`);
      if (dialog) dialog.dataset.appearance = resolveCreativeAppearance();
    },
  };
};
