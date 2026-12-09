"use client";

import { InfoIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";

interface UnmappedValuesNoteProps {
  /** Answers (values, ranked entries or matrix cells) that match no option; nothing shows for none. */
  count: number | undefined;
  className?: string;
}

/**
 * Says that some answers match no option of a question without an Other option, and where to find
 * them (ADR 0069). They still count towards the totals and percentages above.
 */
export const UnmappedValuesNote = ({ count, className }: Readonly<UnmappedValuesNoteProps>) => {
  const { t } = useTranslation();
  if (!count) return null;

  return (
    <p className={cn("flex items-center gap-x-2 px-2 text-sm text-slate-500", className)}>
      <InfoIcon className="size-4 shrink-0" aria-hidden="true" />
      {t("workspace.surveys.summary.unmapped_values_note", { count })}
    </p>
  );
};
