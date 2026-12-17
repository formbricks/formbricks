import {
  POPUP_ROOT_CLASS,
  POPUP_SURVEY_SLOT,
  type TPopupHandle,
  type TPopupView,
  loadPopupImages,
  renderPopup,
} from "@formbricks/creatives";
import type { TSurveyProps, TWebToCore } from "@formbricks/sdk-core/web";
import { resolveCreativeAppearance } from "@/lib/creatives";
import { log } from "@/lib/logger";
import { executeRecaptcha, loadRecaptchaScript } from "@/lib/recaptcha";
import { loadRenderer, setRendererAppearance } from "@/lib/renderer";
import type { TSurveyAnswer } from "@/lib/survey-display";

/**
 * Drawing the Pop-up SDK Core shows (`popup.show`, spec 7, ADR 0106). `renderPopup` draws it in its own
 * shadow root; the survey it holds is mounted in the page's DOM as a child of the Pop-up's host, in the
 * survey slot, because the survey's CSS is document-global and scoped by `#fbjs`. The shell waits for the
 * Pop-up's images (3 s at most) and the survey renderer before showing it, and answers with
 * `popup.shown`, `popup.click`, `popup.closed`, and for the survey the answers a `survey.show` gets.
 */

/** The renderer finds its container by id; one Pop-up is on a page at a time. */
const SURVEY_CONTAINER_ID = "formbricks-popup-survey";

type TPopupAnswer = Extract<TWebToCore, { type: "popup.shown" | "popup.click" | "popup.closed" }>;

interface TShownPopup {
  view: TPopupView;
  /** The held survey's show, `null` without a survey. */
  showId: string | null;
  handle: TPopupHandle | null;
}

/** The survey renderer, with reCAPTCHA first for a spam-protected survey. */
const loadSurveyRenderer = async (props: TSurveyProps) => {
  const renderer = await loadRenderer(props.appUrl);
  if (props.isSpamProtectionEnabled) await loadRecaptchaScript(props.recaptchaSiteKey);
  return renderer;
};

/** A new card of the survey starts at its top: the Pop-up scrolls back to it when it is above the view. */
const scrollToSurvey = (host: HTMLElement, container: HTMLElement): void => {
  const scroller = host.shadowRoot?.querySelector<HTMLElement>(`.${POPUP_ROOT_CLASS}>div`);
  if (!scroller) return;
  const offset = container.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  if (offset < 0) scroller.scrollTop += offset;
};

export const createPopupDisplay = (answer: (message: TPopupAnswer | TSurveyAnswer) => void) => {
  let current: TShownPopup | null = null;

  /** Takes the Pop-up off the page, survey and its custom CSS included. */
  const takeOff = (): void => {
    const shown = current;
    current = null;
    shown?.handle?.remove();
    if (shown?.showId) window.formbricksSurveys?.removeCustomCss?.();
  };

  const mountSurvey = (
    host: HTMLElement,
    renderer: Awaited<ReturnType<typeof loadRenderer>>,
    { id, props }: { id: string; props: TSurveyProps },
    look: NonNullable<TPopupView["survey"]>["look"]
  ): void => {
    const container = document.createElement("div");
    container.id = SURVEY_CONTAINER_ID;
    container.slot = POPUP_SURVEY_SLOT;
    host.append(container);
    let isFirstCard = true;
    renderer.renderSurvey({
      ...props,
      mode: "inline",
      containerId: SURVEY_CONTAINER_ID,
      embedded: true,
      look,
      // The Pop-up takes the focus as it opens; the survey must not pull it to its first field.
      autoFocus: false,
      onDisplayCreated: () => answer({ type: "survey.displayCreated", id }),
      onResponseCreated: (responseId?: string) => answer({ type: "survey.responseCreated", id, responseId }),
      onFinished: (responseId?: string) => answer({ type: "survey.finished", id, responseId }),
      // Embedded, the survey never closes itself: the Pop-up's X does, and SDK Core on its end.
      onClose: () => undefined,
      onPageChange: () => {
        if (!isFirstCard) scrollToSurvey(host, container);
        isFirstCard = false;
      },
      getSetIsResponseSendingFinished: () => undefined,
      getRecaptchaToken: () => executeRecaptcha(props.recaptchaSiteKey),
    });
  };

  /** `popup.show`. One that can't be shown (its renderer did not load) answers `popup.closed` unshown. */
  const show = async (
    view: TPopupView,
    survey: { id: string; props: TSurveyProps } | null
  ): Promise<void> => {
    takeOff();
    const shown: TShownPopup = { view, showId: survey?.id ?? null, handle: null };
    current = shown;
    const fail = (error: unknown): void => {
      log("error", `Pop-up "${view.id}" could not be shown: ${String(error)}`);
      if (current !== shown) return;
      takeOff();
      answer({ type: "popup.closed", id: view.id });
    };

    let renderer: Awaited<ReturnType<typeof loadRenderer>> | null;
    try {
      [renderer] = await Promise.all([
        survey ? loadSurveyRenderer(survey.props) : null,
        loadPopupImages(view),
      ]);
    } catch (error) {
      fail(error);
      return;
    }
    // SDK Core took it back (a creative's press, logout) while it loaded.
    if (current !== shown) return;

    try {
      const handle = renderPopup(view, {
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
      if (survey && renderer && view.survey) mountSurvey(handle.host, renderer, survey, view.survey.look);
      answer({ type: "popup.shown", id: view.id });
    } catch (error) {
      fail(error);
    }
  };

  return {
    show,
    /** `popup.close`, or `survey.close` for its survey (logout): SDK Core expects no answer. */
    close: (showId?: string): void => {
      if (showId === undefined || current?.showId === showId) takeOff();
    },
    /** `survey.update` for its survey: `setAppearance()` switches the survey in place. */
    update: (showId: string, appearance: string): void => {
      if (current?.showId === showId) setRendererAppearance(appearance);
    },
    /** The creatives' appearance changed: the Pop-up's frame switches in place, keeping the survey. */
    redraw: (): void => {
      const dialog = current?.handle?.host.shadowRoot?.querySelector<HTMLElement>(`.${POPUP_ROOT_CLASS}`);
      if (dialog) dialog.dataset.appearance = resolveCreativeAppearance();
    },
  };
};
