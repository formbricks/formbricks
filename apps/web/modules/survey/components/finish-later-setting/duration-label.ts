import type { TFunction } from "i18next";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";

export const getFinishLaterDurationLabel = (duration: TFinishLater["duration"], t: TFunction): string => {
  const labels: Record<TFinishLater["duration"], string> = {
    browserClose: t("workspace.surveys.finish_later.duration_browser_close"),
    "24h": t("workspace.surveys.finish_later.duration_24_hours"),
    "1w": t("workspace.surveys.finish_later.duration_1_week"),
    "1m": t("workspace.surveys.finish_later.duration_1_month"),
  };
  return labels[duration];
};
