import { BellRing, BlocksIcon, Share2Icon, UserIcon } from "lucide-react";
import Link from "next/link";
import React from "react";
import { useTranslation } from "react-i18next";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUser } from "@formbricks/types/user";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import {
  ShareSettingsType,
  ShareViaType,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/types/share";
import { ShareSurveyLink } from "@/modules/analysis/components/ShareSurveyLink";
import { Button } from "@/modules/ui/components/button";

interface SuccessViewProps {
  readonly survey: TSurvey;
  readonly surveyUrl: string;
  readonly publicDomain: string;
  readonly setSurveyUrl: (url: string) => void;
  readonly user: TUser;
  readonly tabs: { id: ShareViaType | ShareSettingsType; label: string; icon: React.ElementType }[];
  readonly handleViewChange: (view: "start" | "share") => void;
  readonly handleEmbedViewWithTab: (tabId: ShareViaType | ShareSettingsType) => void;
  readonly isReadOnly: boolean;
}

export const SuccessView: React.FC<SuccessViewProps> = ({
  survey,
  surveyUrl,
  publicDomain,
  setSurveyUrl,
  user,
  tabs,
  handleViewChange,
  handleEmbedViewWithTab,
  isReadOnly,
}) => {
  const { t } = useTranslation();
  // Personal Links is hidden when Contacts is (ENG-7854), so find it by id rather than by position.
  const personalLinksTab = tabs.find((tab) => tab.id === ShareViaType.PERSONAL_LINKS);
  const { workspace } = useWorkspace();
  return (
    <div className="flex h-full max-w-full flex-col overflow-hidden">
      {survey.type === "link" && (
        <div className="flex h-2/5 w-full flex-col items-center justify-center gap-8 py-[100px] text-center">
          <p className="text-xl font-semibold text-slate-900">
            {t("workspace.surveys.summary.your_survey_is_active")} 🎉
          </p>
          <ShareSurveyLink
            survey={survey}
            surveyUrl={surveyUrl}
            publicDomain={publicDomain}
            setSurveyUrl={setSurveyUrl}
            locale={user.locale}
            enforceSurveyUrlWidth
            isReadOnly={isReadOnly}
          />
        </div>
      )}
      <div className="flex h-full flex-col items-center justify-center gap-8 rounded-b-lg bg-slate-50 px-8 py-4">
        <p className="text-sm font-medium text-slate-900">{t("workspace.surveys.summary.whats_next")}</p>
        <div className={`grid gap-2 ${personalLinksTab ? "grid-cols-4" : "grid-cols-3"}`}>
          <Button
            variant="outline"
            type="button"
            onClick={() => handleViewChange("share")}
            className="flex h-auto flex-col items-center justify-start gap-3 rounded-lg border border-slate-100 bg-white p-4 text-center text-sm font-normal whitespace-normal text-slate-900 hover:border-slate-200 not-disabled:not-aria-disabled:hover:bg-white not-disabled:not-aria-disabled:hover:text-slate-900 md:p-8 [&_svg]:size-8">
            <Share2Icon className="size-8 stroke-1 text-slate-900" />
            {t("workspace.surveys.summary.share_survey")}
          </Button>
          {personalLinksTab && (
            <Button
              variant="outline"
              type="button"
              onClick={() => handleEmbedViewWithTab(personalLinksTab.id)}
              className="flex h-auto flex-col items-center justify-start gap-3 rounded-lg border border-slate-100 bg-white p-4 text-center text-sm font-normal whitespace-normal text-slate-900 hover:border-slate-200 not-disabled:not-aria-disabled:hover:bg-white not-disabled:not-aria-disabled:hover:text-slate-900 md:p-8 [&_svg]:size-8">
              <UserIcon className="size-8 stroke-1 text-slate-900" />
              {t("workspace.surveys.summary.use_personal_links")}
            </Button>
          )}
          <Link
            href={`/account/settings/notifications`}
            className="flex flex-col items-center gap-3 rounded-lg border border-slate-100 bg-white p-4 text-center text-sm text-slate-900 hover:border-slate-200 md:p-8">
            <BellRing className="size-8 stroke-1 text-slate-900" />
            {t("workspace.surveys.summary.configure_alerts")}
          </Link>
          <Link
            href={`/workspaces/${workspace?.id}/settings/workspace/integrations`}
            className="flex flex-col items-center gap-3 rounded-lg border border-slate-100 bg-white p-4 text-center text-sm text-slate-900 hover:border-slate-200 md:p-8">
            <BlocksIcon className="size-8 stroke-1 text-slate-900" />
            {t("workspace.surveys.summary.setup_integrations")}
          </Link>
        </div>
      </div>
    </div>
  );
};
