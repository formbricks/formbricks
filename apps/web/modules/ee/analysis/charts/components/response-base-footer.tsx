"use client";

import { useTranslation } from "react-i18next";

/**
 * "312 records": how many Feedback Records the chart's numbers rest on (GLOSSARY: Record count). A caption,
 * not a section: it sits in the chart's lower-left corner in the quietest ink, with no rule above it, so
 * the eye lands on the chart and finds the count only when it asks for it.
 */
export function ResponseBaseFooter({ count }: Readonly<{ count: number }>) {
  const { t } = useTranslation();
  return (
    <p className="shrink-0 self-start pt-1 text-left text-[11px] leading-4 text-slate-400 tabular-nums">
      {t("workspace.analysis.charts.record_count", { count })}
    </p>
  );
}
