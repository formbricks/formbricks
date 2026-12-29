import type { TFunction } from "i18next";
import { getRecontactOption } from "./recontact-option";
import type { TRecontactSummary } from "./settings-cards";

/**
 * A survey's Recontact options in one line, such as "Shown once · Workspace cooldown": the survey editor's
 * folded card and a Pop-up holding the survey both say it.
 */
export const formatRecontactOptions = (
  summary: Extract<TRecontactSummary, { kind: "options" }>,
  t: TFunction
): string => {
  const recontact = {
    displayOnce: t("workspace.surveys.edit.card_summary.shown_once"),
    displayAtIntervals: t("workspace.surveys.edit.card_summary.every_n_days_until_they_respond", {
      count: summary.displayIntervalDays ?? 1,
    }),
    displaySome: t("workspace.surveys.edit.card_summary.shown_up_to", { count: summary.displayLimit ?? 1 }),
    displayMultiple: t("workspace.surveys.edit.card_summary.until_they_respond"),
    respondMultiple: t("workspace.surveys.edit.card_summary.while_conditions_match"),
  }[getRecontactOption(summary)];
  let cooldown = t("workspace.surveys.edit.card_summary.workspace_cooldown");
  if (summary.cooldown.kind === "none") cooldown = t("workspace.surveys.edit.card_summary.no_cooldown");
  if (summary.cooldown.kind === "days")
    cooldown = t("workspace.surveys.edit.card_summary.cooldown_days", { count: summary.cooldown.days });
  return `${recontact} · ${cooldown}`;
};
