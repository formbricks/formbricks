import { formatPeriod } from "@/modules/ee/analysis/charts/lib/comparison-change";
import { resolvePeriod } from "@/modules/ee/analysis/lib/comparison-period";
import { getTranslatedDatePresetLabel } from "@/modules/ee/analysis/lib/schema-definition";
import type { TExportContext } from "./types";

/**
 * A date range as a file has to say it: a relative one with the days it covered when it was downloaded,
 * since "This month" means another month when the file is opened later. Null is all time.
 */
export const dateRangeText = (
  range: string | [string, string] | null,
  { t, locale, timeZone, now }: Pick<TExportContext, "t" | "locale" | "timeZone" | "now">
): string => {
  if (range === null) return t("workspace.analysis.dashboards.date_filter_all_time");
  const period = resolvePeriod(range, { timeZone, now });
  const days = period ? formatPeriod(period, locale, timeZone) : null;
  if (typeof range !== "string") return days ?? range.join(" – ");
  const label = getTranslatedDatePresetLabel(range, t);
  return days ? `${label} (${days})` : label;
};
