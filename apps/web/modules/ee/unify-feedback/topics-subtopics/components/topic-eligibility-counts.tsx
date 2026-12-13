"use client";
import { useTranslation } from "react-i18next";

/** How many of the dataset's records are open text, the only ones the taxonomy tree is built from. */
export const TopicEligibilityCounts = ({
  eligibleCount,
  excludedCount,
}: Readonly<{ eligibleCount: number; excludedCount?: number }>) => {
  const { t } = useTranslation();
  return (
    <p className="text-xs text-slate-500">
      {excludedCount === undefined
        ? t("workspace.unify.topic_management.exclusions_unavailable")
        : t("workspace.unify.topic_management.open_text_records_used", {
            used: eligibleCount.toLocaleString(),
            total: (eligibleCount + excludedCount).toLocaleString(),
          })}
    </p>
  );
};
