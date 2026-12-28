"use client";

import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useRestrictedAudience } from "@/modules/survey/visibility/hooks/use-restricted-audience";
import type { TRestrictedAuthor } from "@/modules/survey/visibility/lib/collaborate";
import type { TCollaboratorNames } from "@/modules/survey/visibility/lib/collaborators";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

interface RestrictedVisibilityMarkerProps {
  /** Who the survey is restricted to, besides the organization's owners and managers. */
  author: TRestrictedAuthor;
  /** The first collaborators by name, and how many there are. */
  collaborators: TCollaboratorNames | null;
  /** The survey name the marker precedes. */
  children: ReactNode;
}

/**
 * The survey list's mark for a restricted survey, the counterpart of `WorkspaceVisibilityMarker`. It
 * sits inside the row's link, so icon and name stay one focus target; the label follows the name for
 * screen readers, so the link is announced as "{name}, Restricted".
 */
export const RestrictedVisibilityMarker = ({
  author,
  collaborators,
  children,
}: Readonly<RestrictedVisibilityMarkerProps>) => {
  const { t } = useTranslation();
  const label = t("workspace.surveys.visibility.restricted");
  const audience = useRestrictedAudience(author, collaborators);

  return (
    <>
      <TooltipRenderer
        triggerClass="mr-1.5 flex shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-100"
        className="max-w-xs"
        tooltipContent={
          <div className="space-y-1">
            <p className="font-semibold">{label}</p>
            <p className="text-slate-300">
              {t("workspace.surveys.visibility.audience_can_see_survey", { audience })}
            </p>
          </div>
        }>
        <LockIcon className="size-4" aria-hidden="true" />
      </TooltipRenderer>
      {children}
      <span className="sr-only">{`, ${label}`}</span>
    </>
  );
};
