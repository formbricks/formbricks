import type { TFunction } from "i18next";
import type { TDriverFamily } from "@/modules/ee/analysis/lib/key-drivers/query";

type TKeyDriversSubject = {
  family: TDriverFamily;
  isSubtopic: boolean;
  /** The fewest answers a Topic needs. */
  count: number;
};

/** The sentences that name both the score and what it is split by, whole so every language can order them. */
export const getKeyDriversTexts = (
  t: TFunction,
  { family, isSubtopic, count }: TKeyDriversSubject
): { footer: string; empty: string; minimumLabel: string; minimumHelp: string } => {
  const isNps = family === "nps";
  if (isSubtopic) {
    return {
      footer: isNps
        ? t("workspace.analysis.charts.key_drivers_footer_nps_subtopic", { count })
        : t("workspace.analysis.charts.key_drivers_footer_csat_subtopic", { count }),
      empty: isNps
        ? t("workspace.analysis.charts.key_drivers_empty_nps_subtopic", { count })
        : t("workspace.analysis.charts.key_drivers_empty_csat_subtopic", { count }),
      minimumLabel: isNps
        ? t("workspace.analysis.charts.key_drivers_minimum_nps_subtopic")
        : t("workspace.analysis.charts.key_drivers_minimum_csat_subtopic"),
      minimumHelp: t("workspace.analysis.charts.key_drivers_minimum_help_subtopic"),
    };
  }
  return {
    footer: isNps
      ? t("workspace.analysis.charts.key_drivers_footer_nps_topic", { count })
      : t("workspace.analysis.charts.key_drivers_footer_csat_topic", { count }),
    empty: isNps
      ? t("workspace.analysis.charts.key_drivers_empty_nps_topic", { count })
      : t("workspace.analysis.charts.key_drivers_empty_csat_topic", { count }),
    minimumLabel: isNps
      ? t("workspace.analysis.charts.key_drivers_minimum_nps_topic")
      : t("workspace.analysis.charts.key_drivers_minimum_csat_topic"),
    minimumHelp: t("workspace.analysis.charts.key_drivers_minimum_help_topic"),
  };
};
