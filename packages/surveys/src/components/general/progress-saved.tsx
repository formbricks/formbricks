import { useEffect, useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

const CONFIRM_TIMEOUT_MS = 5000;

interface ProgressSavedProps {
  /** Rejects when the survey could not be restarted; when it could, this line is gone. */
  onRestart: () => Promise<void>;
  /** The latest answer isn't stored yet: the note is hidden, but keeps its space so Restart stays in place. */
  isSaving: boolean;
  /** Cardless surveys are drawn on the page itself, whose color or image can be anything. */
  hasOwnSurface: boolean;
}

/** "Progress saved · Restart" below a card. Restarting takes a second click within five seconds. */
export function ProgressSaved({ onRestart, isSaving, hasOwnSurface }: Readonly<ProgressSavedProps>) {
  const { t } = useTranslation();
  const [step, setStep] = useState<"idle" | "confirm" | "restarting">("idle");
  const [hasFailed, setHasFailed] = useState(false);

  useEffect(() => {
    if (step !== "confirm") return undefined;
    const timeout = setTimeout(() => setStep("idle"), CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [step]);

  const handleClick = async (button: HTMLButtonElement) => {
    if (step === "restarting") return;
    setHasFailed(false);
    if (step === "idle") {
      // Safari doesn't focus a clicked button, and leaving it is what turns Confirm back.
      button.focus();
      setStep("confirm");
      return;
    }
    setStep("restarting");
    try {
      await onRestart();
    } catch (error) {
      console.error("Formbricks: could not restart the survey", error);
      setStep("idle");
      setHasFailed(true);
    }
  };

  const isConfirming = step !== "idle";
  return (
    // Off inside a modal survey's live region, which would otherwise read the line out on every page.
    <div aria-live="off" className="text-progress-saved flex flex-col items-center text-center text-xs">
      <p className={cn(hasOwnSurface && "bg-survey-bg rounded-md px-2 py-1")}>
        <span className={cn(isSaving && "invisible")}>{t("common.progress_saved")}</span>
        <span aria-hidden="true" className={cn(isSaving && "invisible")}>
          {" · "}
        </span>
        <button
          type="button"
          // Not `disabled`, which would drop the focus while the survey restarts.
          aria-disabled={step === "restarting"}
          aria-label={isConfirming ? t("common.confirm_restart") : t("common.restart_survey")}
          className="cursor-pointer underline underline-offset-2 aria-disabled:cursor-not-allowed"
          // Safari takes the focus off a pressed button, and that blur would turn Confirm back before its click.
          onMouseDown={(event) => event.preventDefault()}
          onBlur={() => setStep((current) => (current === "confirm" ? "idle" : current))}
          onClick={(event) => void handleClick(event.currentTarget)}>
          {isConfirming ? t("common.confirm") : t("common.restart")}
        </button>
      </p>
      {hasFailed ? (
        <p role="alert" className={cn("mt-1", hasOwnSurface && "bg-survey-bg rounded-md px-2 py-1")}>
          {t("common.restart_failed")}
        </p>
      ) : null}
    </div>
  );
}
