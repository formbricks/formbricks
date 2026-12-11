"use client";
import { useTranslation } from "react-i18next";

export const TopicEligibilityCounts = ({ excludedCount }: Readonly<{ excludedCount?: number }>) => {
  const { t } = useTranslation();
  return (
    <p className="text-xs text-slate-500">
      {excludedCount === undefined
        ? t("workspace.unify.topic_management.exclusions_unavailable")
        : t("workspace.unify.topic_management.excluded_originals", { count: excludedCount })}
    </p>
  );
};
