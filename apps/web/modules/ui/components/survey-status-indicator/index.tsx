"use client";

import { CalendarClockIcon, CheckIcon, type LucideIcon, PauseIcon, PencilIcon } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { Badge } from "@/modules/ui/components/badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { type TStatusBadgeSubject, getStatusBadge } from "./lib/status-badge";

export { type TStatusBadgeSubject, getStatusBadge } from "./lib/status-badge";
export { StatusActionButton, type StatusActionButtonItem } from "./status-action-button";

interface SurveyStatusIndicatorProps {
  readonly status: TSurvey["status"];
  readonly isScheduled?: boolean;
  readonly tooltip?: boolean;
}

const InProgressIndicator = () => (
  <span className="relative flex size-3">
    <span className="absolute inline-flex h-full w-full animate-ping-slow rounded-full bg-green-500 opacity-75"></span>
    <span className="relative inline-flex size-3 rounded-full bg-green-500"></span>
  </span>
);

const IconIndicator = ({
  containerClassName,
  Icon,
}: {
  readonly containerClassName: string;
  readonly Icon: LucideIcon;
}) => (
  <div className={containerClassName}>
    <Icon className="size-3 text-slate-600" />
  </div>
);

const PausedIndicator = ({ isScheduled }: { readonly isScheduled: boolean }) => (
  <IconIndicator
    containerClassName="rounded-full bg-slate-300 p-1"
    Icon={isScheduled ? CalendarClockIcon : PauseIcon}
  />
);

const CompletedIndicator = () => (
  <IconIndicator containerClassName="rounded-full bg-slate-200 p-1" Icon={CheckIcon} />
);

const DraftIndicator = () => (
  <IconIndicator containerClassName="rounded-full bg-slate-300 p-1" Icon={PencilIcon} />
);

const DraftTooltipIndicator = () => (
  <IconIndicator containerClassName="rounded-full bg-slate-200 p-1" Icon={CheckIcon} />
);

const renderStatusIndicator = ({ isScheduled, status, tooltip }: SurveyStatusIndicatorProps): ReactNode => {
  switch (status) {
    case "inProgress":
      return <InProgressIndicator />;
    case "paused":
      return <PausedIndicator isScheduled={isScheduled ?? false} />;
    case "completed":
      return <CompletedIndicator />;
    case "draft":
      return tooltip ? <DraftTooltipIndicator /> : <DraftIndicator />;
    default:
      return null;
  }
};

const renderTooltipContent = ({
  isScheduled,
  status,
  t,
}: Pick<SurveyStatusIndicatorProps, "isScheduled" | "status"> & {
  t: ReturnType<typeof useTranslation>["t"];
}): ReactNode => {
  switch (status) {
    case "inProgress":
      return (
        <>
          <span>{t("common.gathering_responses")}</span>
          <InProgressIndicator />
        </>
      );
    case "paused":
      return (
        <>
          <span>{isScheduled ? t("common.survey_scheduled") : t("common.survey_paused")}</span>
          <PausedIndicator isScheduled={isScheduled ?? false} />
        </>
      );
    case "completed":
      return (
        <>
          <span>{t("common.survey_completed")}</span>
          <CompletedIndicator />
        </>
      );
    default:
      return null;
  }
};

export const SurveyStatusIndicator = ({
  status,
  isScheduled = false,
  tooltip,
}: SurveyStatusIndicatorProps) => {
  const { t } = useTranslation();

  if (tooltip) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>{renderStatusIndicator({ status, isScheduled, tooltip })}</TooltipTrigger>
          <TooltipContent>
            <div className="flex items-center gap-x-2">
              {renderTooltipContent({ status, isScheduled, t })}
            </div>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return <span>{renderStatusIndicator({ status, isScheduled, tooltip })}</span>;
};

type TStatusBadgeProps = TStatusBadgeSubject & {
  /** `tiny` in a table row, `normal` beside a page title. */
  readonly size?: "tiny" | "normal";
  readonly className?: string;
};

/**
 * Where a survey, creative, workflow or response stands, as a Badge with the same word and colour on every
 * screen (`getStatusBadge`). Where the status can change, a button beside it names the change.
 */
export const StatusBadge = ({ size = "tiny", className, ...subject }: TStatusBadgeProps) => {
  const { t } = useTranslation();
  const badge = getStatusBadge(subject, t);
  return <Badge text={badge.label} type={badge.type} size={size} className={className} />;
};
