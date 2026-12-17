import { BOOT_FAILED_MESSAGE_ID } from "@/modules/survey/link/lib/boot-recovery";
import { Button } from "@/modules/ui/components/button";
import { LinkSurveyBootMarker } from "./link-survey-boot-marker";

interface LinkSurveyBootRecoveryProps {
  readonly message: string;
  readonly reloadLabel: string;
}

/**
 * The `/s/` half of the boot recovery (ENG-7616): the plain message the watchdog reveals when the page
 * cannot boot, and the marker that tells it the page did. The message is server-rendered and hidden, so it
 * works with no React at all and is still translated; the watchdog wires its button.
 */
export const LinkSurveyBootRecovery = ({ message, reloadLabel }: LinkSurveyBootRecoveryProps) => (
  <>
    <div
      id={BOOT_FAILED_MESSAGE_ID}
      role="alert"
      hidden
      className="fixed inset-0 z-9999 flex h-dvh w-full flex-col items-center justify-center gap-y-4 bg-slate-50 px-4 text-center">
      <p className="text-lg text-slate-800">{message}</p>
      <Button type="button">{reloadLabel}</Button>
    </div>
    <LinkSurveyBootMarker />
  </>
);
