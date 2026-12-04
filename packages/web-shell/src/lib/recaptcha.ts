import { RECAPTCHA_SCRIPT_ID } from "@/lib/constants";
import { log } from "@/lib/logger";

/**
 * Google reCAPTCHA v3 for spam-protected surveys, moved from the old JS Core's `lib/common/recaptcha.ts`.
 * SDK Core decides whether a survey is protected (`isSpamProtectionEnabled` on `survey.show`); the shell
 * loads the script before the survey shows and hands the renderer a token getter.
 */

/** Loads the reCAPTCHA script once per page. */
export const loadRecaptchaScript = (recaptchaSiteKey: string | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    if (document.getElementById(RECAPTCHA_SCRIPT_ID)) {
      resolve();
      return;
    }
    if (!recaptchaSiteKey) {
      reject(new Error("reCAPTCHA site key not found"));
      return;
    }

    const script = document.createElement("script");
    script.id = RECAPTCHA_SCRIPT_ID;
    script.src = `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(recaptchaSiteKey)}`;
    script.async = true;
    script.defer = true;
    if (window.__formbricksNonce) script.nonce = window.__formbricksNonce;
    script.onload = () => {
      resolve();
    };
    script.onerror = () => {
      // Off the page, so the next call loads it again instead of finding this dead one.
      script.remove();
      reject(new Error("Error loading reCAPTCHA script"));
    };
    document.head.appendChild(script);
  });

/** A reCAPTCHA token for the response, or `null` when there is none to get. */
export const executeRecaptcha = async (
  recaptchaSiteKey: string | undefined,
  action = "submit_response"
): Promise<string | null> => {
  if (!recaptchaSiteKey) return null;

  try {
    await loadRecaptchaScript(recaptchaSiteKey);
    const { grecaptcha } = window;
    if (!grecaptcha) {
      log("debug", "reCAPTCHA API not available");
      return null;
    }
    return await new Promise<string>((resolve, reject) => {
      grecaptcha.ready(() => {
        grecaptcha.execute(recaptchaSiteKey, { action }).then(resolve, (error: unknown) => {
          reject(new Error(String(error)));
        });
      });
    });
  } catch (error) {
    log(
      "debug",
      `Error during reCAPTCHA execution: ${error instanceof Error ? error.message : "Unknown error"}`
    );
    return null;
  }
};
