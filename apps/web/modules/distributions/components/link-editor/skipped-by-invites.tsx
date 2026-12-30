"use client";

import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface SkippedByInvitesProps {
  isSkipped: boolean;
  /** Why it doesn't apply; that invites skip it, when left out. */
  reason?: string;
  children: ReactNode;
}

/** A switch that doesn't apply on an invite-only Link: shown disabled, with a lock whose tooltip says why. */
export const SkippedByInvites = ({ isSkipped, reason, children }: Readonly<SkippedByInvitesProps>) => {
  const { t } = useTranslation();
  if (!isSkipped) return <>{children}</>;
  const tooltip = reason ?? t("workspace.surveys.distributions.editor.invites_skip_this");
  return (
    <div className="flex items-center">
      <div className="min-w-0 flex-1">{children}</div>
      <TooltipRenderer tooltipContent={tooltip}>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tooltip} className="text-slate-400">
          <LockIcon aria-hidden="true" />
        </Button>
      </TooltipRenderer>
    </div>
  );
};
