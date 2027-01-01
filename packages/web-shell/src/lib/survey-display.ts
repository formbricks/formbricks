import type { TSurveyProps, TWebToCore, TWebToShell } from "@formbricks/sdk-core/web";
import { log } from "@/lib/logger";
import { executeRecaptcha, loadRecaptchaScript } from "@/lib/recaptcha";
import { loadRenderer, removeSurveyFromPage, setRendererAppearance } from "@/lib/renderer";

/**
 * What the shell answers about a show. `responseId` is absent only where the renderer has none (offline,
 * preview); JSON then leaves it out, as the old JS Core passed `undefined` on.
 */
export type TSurveyAnswer =
  | { type: "survey.displayCreated" | "survey.closed"; id: string }
  | { type: "survey.responseCreated" | "survey.finished"; id: string; responseId?: string }
  | { type: "survey.failed"; id: string; reason: string }
  | Extract<
      TWebToCore,
      { type: "survey.continued" | "survey.closing" | "survey.responseSaved" | "survey.restart" }
    >;

type TSavedMessage = Extract<TWebToCore, { type: "survey.responseSaved" }>;
type TRestartedMessage = Extract<TWebToShell, { type: "survey.restarted" }>;

/** The renderer's saves waiting for SDK Core's `survey.keyKept`, by show. SDK Core answers them in order. */
const waitingSaves = new Map<string, ((isKept: boolean) => void)[]>();

/** `survey.keyKept`: tells the renderer whether this browser can continue the response later. */
export const settleKeyKept = (id: string, isKept: boolean): void => {
  const waiting = waitingSaves.get(id);
  waiting?.shift()?.(isKept);
  if (!waiting?.length) waitingSaves.delete(id);
};

/** The renderer's Restart waiting for SDK Core's `survey.restarted`, by show. */
const waitingRestarts = new Map<string, (message: TRestartedMessage) => void>();

export const settleRestart = (message: TRestartedMessage): void => {
  waitingRestarts.get(message.id)?.(message);
  waitingRestarts.delete(message.id);
};

/**
 * The survey renderer, with reCAPTCHA first for a spam-protected survey: without it no response could be
 * saved. Rejects when either fails to load.
 */
export const loadSurveyRenderer = async (props: TSurveyProps) => {
  const renderer = await loadRenderer(props.appUrl);
  if (props.isSpamProtectionEnabled) await loadRecaptchaScript(props.recaptchaSiteKey);
  return renderer;
};

/**
 * The renderer callbacks every show answers SDK Core with, under its show id: in the website survey card
 * and inside a Pop-up alike.
 */
export const getSurveyAnswerCallbacks = (
  id: string,
  props: TSurveyProps,
  answer: (message: TSurveyAnswer) => void
) => ({
  onDisplayCreated: () => {
    answer({ type: "survey.displayCreated", id });
  },
  onResponseCreated: (responseId?: string) => {
    answer({ type: "survey.responseCreated", id, responseId });
  },
  onFinished: (responseId?: string) => {
    answer({ type: "survey.finished", id, responseId });
  },
  onResponseSaved: (save: Omit<TSavedMessage, "type" | "id">) =>
    new Promise<boolean>((resolve) => {
      waitingSaves.set(id, [...(waitingSaves.get(id) ?? []), resolve]);
      answer({ type: "survey.responseSaved", id, ...save });
    }),
  onClosing: () => {
    answer({ type: "survey.closing", id });
  },
  // Only a survey with Finish later on asks for a key, and one that continues a response has it stored.
  ...(props.requestContinueKey === true && {
    isProgressSaved: Boolean(props.continuedResponse),
    onRestart: () =>
      new Promise<Pick<TRestartedMessage, "hiddenFieldsRecord">>((resolve, reject) => {
        waitingRestarts.set(id, ({ isRestarted, hiddenFieldsRecord }) => {
          if (isRestarted) resolve({ hiddenFieldsRecord });
          else reject(new Error("the response could not be ended"));
        });
        answer({ type: "survey.restart", id });
      }),
  }),
  getSetIsResponseSendingFinished: () => undefined,
  getRecaptchaToken: () => executeRecaptcha(props.recaptchaSiteKey),
});

/** The element that has the focus, inside open shadow roots too (a creative's button), or `null` for none. */
const getFocused = (): Element | null => {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused === document.body ? null : focused;
};

/**
 * Draws what SDK Core shows (`survey.show`), and answers with what the renderer reports. Exactly one of
 * `survey.closed` or `survey.failed` ends every show (ENG-7623 #8). SDK Core alone decides "one survey at
 * a time", so a second show while one is up is a bug there and is answered `busy`.
 */
export const createSurveyDisplay = (answer: (message: TSurveyAnswer) => void) => {
  // The show on the page, or on its way there while the renderer loads.
  let activeShowId: string | null = null;
  // The active show's appearance, kept up to date by `survey.update` while the renderer loads.
  let activeAppearance = "";
  // What a press that opened the active show left the focus on (`autoFocus`, see `returnFocus`).
  let pressed: HTMLElement | null = null;

  /**
   * A survey a press opened takes the focus, so once it is off the page the focus goes back to what was
   * pressed (a Feedback button, a Banner's button), as a dialog returns it: if that is still on the page
   * and nothing else took the focus meanwhile. Otherwise it stays on the page's body.
   */
  const returnFocus = (): void => {
    if (pressed?.isConnected && !getFocused()) pressed.focus({ preventScroll: true });
    pressed = null;
  };

  const end = (id: string, message: TSurveyAnswer): void => {
    if (activeShowId !== id) return;
    activeShowId = null;
    answer(message);
  };

  const show = async (id: string, props: TSurveyProps): Promise<void> => {
    if (activeShowId !== null) {
      answer({ type: "survey.failed", id, reason: "busy" });
      return;
    }
    activeShowId = id;
    activeAppearance = props.appearance;
    // Read now: the press that opened it still holds the focus, before the renderer loads and moves it.
    pressed = props.autoFocus ? (getFocused() as HTMLElement | null) : null;

    let renderer: Awaited<ReturnType<typeof loadRenderer>>;
    try {
      renderer = await loadSurveyRenderer(props);
    } catch (error) {
      log("error", `Failed to load the Formbricks survey renderer or reCAPTCHA: ${String(error)}`);
      end(id, { type: "survey.failed", id, reason: `load error: ${String(error)}` });
      return;
    }
    // SDK Core closed it (logout) while the renderer loaded: it expects no answer for it any more.
    if (activeShowId !== id) return;

    try {
      renderer.renderSurvey({
        ...props,
        appearance: activeAppearance,
        ...getSurveyAnswerCallbacks(id, props, answer),
        // The renderer calls it with no arguments when the respondent closes the survey or the ending
        // card closes itself.
        onClose: () => {
          if (activeShowId !== id) return;
          removeSurveyFromPage();
          returnFocus();
          end(id, { type: "survey.closed", id });
        },
      });
      if (props.continuedResponse) answer({ type: "survey.continued", id });
    } catch (error) {
      log("error", `The Formbricks survey renderer failed: ${String(error)}`);
      removeSurveyFromPage();
      end(id, { type: "survey.failed", id, reason: `render error: ${String(error)}` });
    }
  };

  /** `survey.close` (logout): SDK Core has already forgotten the show, so nothing is answered. */
  const close = (id: string): void => {
    if (activeShowId !== id) return;
    activeShowId = null;
    removeSurveyFromPage();
    returnFocus();
  };

  /** `survey.update`: `setAppearance()` while a survey is open switches it in place. */
  const update = (id: string, appearance: string): void => {
    if (activeShowId !== id) return;
    activeAppearance = appearance;
    setRendererAppearance(appearance);
  };

  return { show, close, update };
};
