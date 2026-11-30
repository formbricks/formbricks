import { BOOT_FAILED_MESSAGE_ID, BOOT_WATCHDOG_SCRIPT } from "@/modules/survey/link/lib/boot-recovery";
import { LinkSurveyBootMarker } from "./link-survey-boot-marker";

interface LinkSurveyBootRecoveryProps {
  readonly nonce: string | undefined;
  readonly message: string;
  readonly reloadLabel: string;
}

/**
 * The link survey's last line of defence when the page crashes before React runs (ENG-7616): the watchdog
 * script (see `boot-recovery.ts`), the plain message it reveals, and the marker that tells it the page
 * booted. The message is plain HTML rendered hidden on the server, so it works with no React at all and
 * is still translated. The page's CSP runs the inline script only with the request's nonce.
 */
export const LinkSurveyBootRecovery = ({ nonce, message, reloadLabel }: LinkSurveyBootRecoveryProps) => (
  <>
    <div
      id={BOOT_FAILED_MESSAGE_ID}
      role="alert"
      hidden
      className="fixed inset-0 z-9999 flex h-dvh w-full flex-col items-center justify-center gap-y-4 bg-slate-50 px-4 text-center">
      <p className="text-lg text-slate-800">{message}</p>
      <button
        type="button"
        className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus:ring-2 focus:ring-slate-500 focus:ring-offset-2 focus:outline-none">
        {reloadLabel}
      </button>
    </div>
    <script nonce={nonce} dangerouslySetInnerHTML={{ __html: BOOT_WATCHDOG_SCRIPT }} />
    <LinkSurveyBootMarker />
  </>
);
