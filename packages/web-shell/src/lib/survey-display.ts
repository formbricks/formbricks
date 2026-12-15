import type { TSurveyProps } from "@formbricks/sdk-core/web";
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
  | { type: "survey.failed"; id: string; reason: string };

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

    let renderer: Awaited<ReturnType<typeof loadRenderer>>;
    try {
      renderer = await loadRenderer(props.appUrl);
    } catch (error) {
      log("error", `Failed to load the Formbricks survey renderer: ${String(error)}`);
      end(id, { type: "survey.failed", id, reason: `load error: ${String(error)}` });
      return;
    }
    // A spam-protected survey needs reCAPTCHA before it shows: without it no response could be saved.
    if (props.isSpamProtectionEnabled) {
      try {
        await loadRecaptchaScript(props.recaptchaSiteKey);
      } catch (error) {
        log("error", `Failed to load reCAPTCHA: ${String(error)}`);
        end(id, { type: "survey.failed", id, reason: `reCAPTCHA load error: ${String(error)}` });
        return;
      }
    }
    // SDK Core closed it (logout) while the renderer loaded: it expects no answer for it any more.
    if (activeShowId !== id) return;

    try {
      renderer.renderSurvey({
        ...props,
        appearance: activeAppearance,
        onDisplayCreated: () => {
          answer({ type: "survey.displayCreated", id });
        },
        onResponseCreated: (responseId?: string) => {
          answer({ type: "survey.responseCreated", id, responseId });
        },
        onFinished: (responseId?: string) => {
          answer({ type: "survey.finished", id, responseId });
        },
        // The renderer calls it with no arguments when the respondent closes the survey or the ending
        // card closes itself.
        onClose: () => {
          if (activeShowId !== id) return;
          removeSurveyFromPage();
          end(id, { type: "survey.closed", id });
        },
        getSetIsResponseSendingFinished: () => undefined,
        getRecaptchaToken: () => executeRecaptcha(props.recaptchaSiteKey),
      });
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
  };

  /** `survey.update`: `setAppearance()` while a survey is open switches it in place. */
  const update = (id: string, appearance: string): void => {
    if (activeShowId !== id) return;
    activeAppearance = appearance;
    setRendererAppearance(appearance);
  };

  return { show, close, update };
};
