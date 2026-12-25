"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { ResetProgressButton } from "@/modules/ui/components/reset-progress-button";

interface SurveyPreviewBarProps {
  readonly onRestart: () => void;
  /** Controls left of Restart. */
  readonly children?: ReactNode;
  readonly className?: string;
}

/** The bar on top of every survey preview: nobody should take one for the live survey. */
export const SurveyPreviewBar = ({ onRestart, children, className }: SurveyPreviewBarProps) => {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "grid w-full grid-cols-[auto_auto] items-center justify-between gap-2 bg-slate-600 px-4 py-2 text-sm text-white shadow-xs sm:grid-cols-[1fr_auto_1fr]",
        className
      )}>
      <div className="hidden sm:block" />
      <p>{t("s.preview_answers_not_saved")}</p>
      <div className="flex items-center gap-2 justify-self-end">
        {children}
        <ResetProgressButton onClick={onRestart} />
      </div>
    </div>
  );
};
