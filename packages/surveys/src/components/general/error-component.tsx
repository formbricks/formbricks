import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { TResponseErrorCodesEnum } from "@/types/response-error-codes";

interface ErrorComponentProps {
  readonly errorType:
    | TResponseErrorCodesEnum.RecaptchaError
    | TResponseErrorCodesEnum.InvalidDeviceError
    | TResponseErrorCodesEnum.ResponseAlreadyCompleted
    | TResponseErrorCodesEnum.ResponseSendingErrorPermanent
    | TResponseErrorCodesEnum.SurveyClosed;
  /** Drawn in a frame the caller owns (`embedded`): no panel of its own, so it does not show as a box. */
  readonly embedded?: boolean;
}

export function ErrorComponent({ errorType, embedded = false }: ErrorComponentProps) {
  const { t } = useTranslation();
  const errorData = {
    [TResponseErrorCodesEnum.RecaptchaError]: {
      title: t("errors.recaptcha_error.title"),
      message: t("errors.recaptcha_error.message"),
    },
    [TResponseErrorCodesEnum.InvalidDeviceError]: {
      title: t("errors.invalid_device_error.title"),
      message: t("errors.invalid_device_error.message"),
    },
    [TResponseErrorCodesEnum.ResponseAlreadyCompleted]: {
      title: t("errors.response_already_completed.title"),
      message: t("errors.response_already_completed.message"),
    },
    [TResponseErrorCodesEnum.ResponseSendingErrorPermanent]: {
      title: t("errors.response_sending_error_permanent.title"),
      message: t("errors.response_sending_error_permanent.message"),
    },
    [TResponseErrorCodesEnum.SurveyClosed]: {
      title: t("errors.survey_closed.title"),
      message: t("errors.survey_closed.message"),
    },
  };

  const error = errorData[errorType];

  return (
    <div
      className={cn(
        "text-heading flex flex-col items-center text-center",
        embedded ? "py-8" : "bg-survey-bg p-8"
      )}
      role="alert"
      aria-live="assertive">
      <span className="mb-1.5 text-base leading-6 font-bold">{error.title}</span>
      <p className="max-w-lg text-sm leading-6 font-normal">{error.message}</p>
    </div>
  );
}
