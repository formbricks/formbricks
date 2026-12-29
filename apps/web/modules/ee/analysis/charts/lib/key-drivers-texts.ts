import type { TFunction } from "i18next";
import type { TV3KeyDrivers } from "@/app/api/v3/charts/lib/resources";
import type { TDriverFamily } from "@/modules/ee/analysis/lib/key-drivers/query";

type TKeyDriversSubject = {
  family: TDriverFamily;
  isSubtopic: boolean;
  /** The fewest records with an answer to the score a Topic needs. */
  count: number;
};

type TKeyDriversTexts = {
  footer: string;
  /** Over the names and the record count beside each. */
  header: string;
  empty: string;
  minimumLabel: string;
  minimumHelp: string;
};

/** The sentences that name both the score and what it is split by, whole so every language can order them. */
export const getKeyDriversTexts = (
  t: TFunction,
  { family, isSubtopic, count }: TKeyDriversSubject
): TKeyDriversTexts => {
  const isNps = family === "nps";
  if (isSubtopic) {
    return {
      footer: t("workspace.analysis.charts.key_drivers_footer_subtopic", { count }),
      header: t("workspace.analysis.charts.key_drivers_subtopic_records"),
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
    footer: t("workspace.analysis.charts.key_drivers_footer_topic", { count }),
    header: t("workspace.analysis.charts.key_drivers_topic_records"),
    empty: isNps
      ? t("workspace.analysis.charts.key_drivers_empty_nps_topic", { count })
      : t("workspace.analysis.charts.key_drivers_empty_csat_topic", { count }),
    minimumLabel: isNps
      ? t("workspace.analysis.charts.key_drivers_minimum_nps_topic")
      : t("workspace.analysis.charts.key_drivers_minimum_csat_topic"),
    minimumHelp: t("workspace.analysis.charts.key_drivers_minimum_help_topic"),
  };
};

/** What the chart is split by, as the builder and a download name it. */
export const getKeyDriversSplitLabel = (t: TFunction, isSubtopic: boolean): string =>
  isSubtopic
    ? t("workspace.analysis.charts.key_drivers_by_subtopic")
    : t("workspace.analysis.charts.key_drivers_by_topic");

/** Why a chart without a bar is empty: no Topics yet, one every response mentions, or too few records. */
export const getKeyDriversEmptyReason = (
  t: TFunction,
  { empty }: Pick<TKeyDriversTexts, "empty">,
  { hasTopics, mentionedByAll }: Pick<TV3KeyDrivers, "hasTopics" | "mentionedByAll">
): string => {
  if (!hasTopics) return t("workspace.analysis.charts.key_drivers_no_topics");
  const [topic] = mentionedByAll;
  return topic ? t("workspace.analysis.charts.key_drivers_mentioned_by_all", { topic }) : empty;
};
