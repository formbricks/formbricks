"use client";

import { AlertCircleIcon, InfoIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { TDisplayWithContact } from "@formbricks/types/displays";
import { TUserLocale } from "@formbricks/types/user";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { ContactNotAvailable } from "@/modules/analysis/components/contact-not-available";
import { Button } from "@/modules/ui/components/button";
import { useTimeSince } from "@/modules/ui/hooks/use-time-since";

interface SummaryImpressionsProps {
  readonly displays: TDisplayWithContact[];
  readonly isLoading: boolean;
  readonly hasMore: boolean;
  readonly displaysError: string | null;
  readonly locale: TUserLocale;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
}

const getDisplayContactIdentifier = (display: TDisplayWithContact): string => {
  if (!display.contact) return "";
  return display.contact.attributes?.email || display.contact.attributes?.userId || display.contact.id;
};

export const SummaryImpressions = ({
  displays,
  isLoading,
  hasMore,
  displaysError,
  locale,
  onLoadMore,
  onRetry,
}: SummaryImpressionsProps) => {
  const { t } = useTranslation();
  const timeSince = useTimeSince();
  const { workspace } = useWorkspace();

  // A contact the workspace no longer reaches (another contact directory, or none) shows no link and none
  // of its current attributes, like an anonymous display, with the "Contact not available" marker.
  const renderContact = (display: TDisplayWithContact) => {
    if (!display.contact) {
      return <span className="break-all text-slate-600">{t("common.anonymous")}</span>;
    }
    if (display.contact.unavailable) {
      return (
        <div className="flex flex-wrap items-center gap-x-2">
          <span className="break-all text-slate-600">{t("common.anonymous")}</span>
          <ContactNotAvailable />
        </div>
      );
    }
    return (
      <Link
        className="ph-no-capture break-all text-slate-600 hover:underline"
        href={`/workspaces/${workspace?.id}/contacts/${display.contact.id}`}>
        {getDisplayContactIdentifier(display)}
      </Link>
    );
  };

  const renderContent = () => {
    if (displaysError) {
      return (
        <div className="p-8">
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="flex items-center gap-2 text-red-600">
              <AlertCircleIcon className="size-5" />
              <span className="text-sm font-medium">{t("common.error_loading_data")}</span>
            </div>
            <p className="text-sm text-slate-500">{displaysError}</p>
            <Button onClick={onRetry} variant="secondary" size="sm">
              {t("common.try_again")}
            </Button>
          </div>
        </div>
      );
    }

    if (displays.length === 0) {
      return (
        <div className="p-8 text-center text-sm text-slate-500">
          {t("workspace.surveys.summary.no_identified_impressions")}
        </div>
      );
    }

    return (
      <>
        <div className="grid min-h-10 grid-cols-4 items-center border-b border-slate-200 bg-slate-100 text-sm font-semibold text-slate-600">
          <div className="col-span-2 px-4 md:px-6">{t("common.user")}</div>
          <div className="col-span-2 px-4 md:px-6">{t("workspace.contacts.survey_viewed_at")}</div>
        </div>

        <div className="max-h-[62vh] overflow-y-auto">
          {displays.map((display) => (
            <div
              key={display.id}
              className="grid grid-cols-4 items-center border-b border-slate-100 py-2 text-xs text-slate-800 last:border-transparent md:text-sm">
              <div className="col-span-2 pl-4 md:pl-6">{renderContact(display)}</div>
              <div className="col-span-2 px-4 text-slate-500 md:px-6">
                {timeSince(display.createdAt.toString(), locale)}
              </div>
            </div>
          ))}
        </div>

        {hasMore && (
          <div className="flex justify-center border-t border-slate-100 py-4">
            <Button onClick={onLoadMore} variant="secondary" size="sm">
              {t("common.load_more")}
            </Button>
          </div>
        )}
      </>
    );
  };

  if (isLoading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-xs">
        <div className="flex items-center justify-center">
          <div className="h-6 w-32 animate-pulse rounded-full bg-slate-200"></div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex items-center gap-2 rounded-t-xl border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
        <InfoIcon className="size-4 shrink-0" />
        <span>{t("workspace.surveys.summary.impressions_identified_only")}</span>
      </div>
      {renderContent()}
    </div>
  );
};
