"use client";

import { SquarePenIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import type { TSegment } from "@formbricks/types/segment";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { IconBar } from "@/modules/ui/components/iconbar";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";
import { useDistribution } from "../hooks/use-distributions";
import { getDistributionEditPath } from "../lib/paths";
import { DistributionLink } from "./distribution-link";
import { DistributionStats } from "./distribution-stats";
import { LinkInvites } from "./invites/link-invites";
import { SocialShareButtons } from "./social-share-buttons";

interface DistributionPageProps {
  workspaceId: string;
  surveyId: string;
  distributionId: string;
  /** What a Social post's share buttons post along with the link. */
  surveyName: string;
  isReadOnly: boolean;
  isContactsEnabled: boolean;
  segments: TSegment[];
}

/** One distribution: its name and status, its link, its numbers, and on a Link its invites. */
export const DistributionPage = ({
  workspaceId,
  surveyId,
  distributionId,
  surveyName,
  isReadOnly,
  isContactsEnabled,
  segments,
}: Readonly<DistributionPageProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const query = useDistribution({ surveyId, distributionId });
  const distribution = query.data;

  if (!distribution) {
    return (
      <PageContentWrapper>
        {query.isError ? (
          <div className="flex w-full flex-col items-center justify-center gap-4 py-16 text-slate-600">
            <p>{getV3ApiErrorMessage(query.error, t("common.something_went_wrong_please_try_again"))}</p>
            <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
              {t("common.try_again")}
            </Button>
          </div>
        ) : (
          <div className="space-y-6" aria-busy="true">
            <Skeleton className="h-9 w-72" />
            <Skeleton className="h-9 w-full max-w-3xl" />
          </div>
        )}
      </PageContentWrapper>
    );
  }

  return (
    <PageContentWrapper>
      <PageHeader
        pageTitle={
          <span className="flex min-w-0 items-center gap-3">
            <span className="min-w-0 truncate">{distribution.name}</span>
            <StatusBadge status={distribution.status} size="normal" />
          </span>
        }
        cta={
          <IconBar
            actions={[
              {
                icon: SquarePenIcon,
                tooltip: t("common.edit"),
                onClick: () => router.push(getDistributionEditPath(workspaceId, surveyId, distributionId)),
                isVisible: !isReadOnly && distribution.status !== "archived",
              },
            ]}
          />
        }
      />

      {distribution.type === "social_post" && (
        <SocialShareButtons link={distribution.link} text={surveyName} />
      )}
      {distribution.access === "invite_only" ? (
        // Opened without an invite, this link refuses everyone, so there is nothing to copy.
        <Alert variant="info" alertRole="note" className="max-w-3xl">
          <AlertDescription>{t("workspace.surveys.distributions.invite_only_link_note")}</AlertDescription>
        </Alert>
      ) : (
        <DistributionLink link={distribution.link} />
      )}
      <DistributionStats surveyId={surveyId} distributionId={distributionId} />

      {distribution.type === "link" && (
        <LinkInvites
          surveyId={surveyId}
          distributionId={distributionId}
          isReadOnly={isReadOnly}
          isArchived={distribution.status === "archived"}
          isContactsEnabled={isContactsEnabled}
          segments={segments}
        />
      )}
    </PageContentWrapper>
  );
};
