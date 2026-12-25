"use client";

import { PauseIcon, PlayIcon, SquarePenIcon, ZapIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TSegment } from "@formbricks/types/segment";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { GoBackButton } from "@/modules/ui/components/go-back-button";
import { IconBar } from "@/modules/ui/components/iconbar";
import { TruncationTooltip } from "@/modules/ui/components/info-tooltip";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";
import {
  useDistribution,
  useDistributionRowActions,
  usePublishDistribution,
} from "../hooks/use-distributions";
import { getDistributionEditPath, getDistributionsPath } from "../lib/paths";
import { DistributionLink } from "./distribution-link";
import { DistributionStats } from "./distribution-stats";
import { LinkInvites } from "./invites/link-invites";
import { SocialShareButtons } from "./social-share-buttons";
import { SurveyClosedNote } from "./survey-closed-note";

interface DistributionPageProps {
  workspaceId: string;
  surveyId: string;
  distributionId: string;
  /** Named above the distribution, and what a Social post's share buttons post along with the link. */
  surveyName: string;
  isReadOnly: boolean;
  isContactsEnabled: boolean;
  segments: TSegment[];
}

/** A draft's link opens nothing yet: says so, and takes it live. */
const DraftNote = ({
  surveyId,
  distributionId,
  canEdit,
}: Readonly<{ surveyId: string; distributionId: string; canEdit: boolean }>) => {
  const { t } = useTranslation();
  const publish = usePublishDistribution(surveyId);
  // Awaited rather than given callbacks: this note is gone by the time a publish has settled.
  const handlePublish = async () => {
    try {
      await publish.mutateAsync({ surveyId, distributionId });
      toast.success(t("workspace.surveys.distributions.editor.toast_published"));
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };
  return (
    <Alert variant="info" size="small" alertRole="status" className="max-w-3xl">
      <AlertDescription>{t("workspace.surveys.distributions.draft_note")}</AlertDescription>
      {canEdit && (
        <AlertButton loading={publish.isPending} onClick={() => void handlePublish()}>
          <ZapIcon />
          {t("workspace.surveys.distributions.editor.publish")}
        </AlertButton>
      )}
    </Alert>
  );
};

/** One distribution: its name, status and numbers, and on a Link its address and invites. */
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
  const { move } = useDistributionRowActions(surveyId);
  const [isPauseOpen, setIsPauseOpen] = useState(false);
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

  const isDraft = distribution.status === "draft";

  const handleMove = (action: "pause" | "resume") =>
    move.mutate(
      { surveyId, distributionId, move: action },
      {
        onSuccess: () =>
          toast.success(
            action === "pause"
              ? t("workspace.surveys.distributions.toast_paused")
              : t("workspace.surveys.distributions.toast_resumed")
          ),
        onError: (error) =>
          toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))),
        onSettled: () => setIsPauseOpen(false),
      }
    );

  return (
    <PageContentWrapper>
      <div className="flex min-w-0 items-center gap-3">
        <GoBackButton url={getDistributionsPath(workspaceId, surveyId)} />
        <TruncationTooltip className="min-w-0 truncate text-sm text-slate-500">
          {surveyName}
        </TruncationTooltip>
      </div>
      <PageHeader
        pageTitle={
          <span className="flex min-w-0 items-center gap-3">
            <TruncationTooltip className="min-w-0 truncate">{distribution.name}</TruncationTooltip>
            <StatusBadge status={distribution.status} size="normal" />
          </span>
        }
        cta={
          <IconBar
            actions={[
              {
                icon: PauseIcon,
                tooltip: t("workspace.surveys.distributions.pause"),
                onClick: () => setIsPauseOpen(true),
                isVisible: !isReadOnly && distribution.status === "active",
              },
              {
                icon: PlayIcon,
                tooltip: t("workspace.surveys.distributions.resume"),
                onClick: () => handleMove("resume"),
                isVisible: !isReadOnly && distribution.status === "paused",
                isLoading: move.isPending,
              },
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

      <SurveyClosedNote />
      {isDraft && <DraftNote surveyId={surveyId} distributionId={distributionId} canEdit={!isReadOnly} />}
      {/* A post that isn't live would send people to a closed screen. */}
      {distribution.type === "social_post" && distribution.status === "active" && (
        <SocialShareButtons link={distribution.link} text={surveyName} />
      )}
      {distribution.access === "invite_only" && (
        // Opened without an invite, this link refuses everyone, so there is nothing to copy.
        <Alert variant="info" alertRole="note" className="max-w-3xl">
          <AlertDescription>
            {isReadOnly
              ? t("workspace.surveys.distributions.invite_only_link_note_read_only")
              : t("workspace.surveys.distributions.invite_only_link_note")}
          </AlertDescription>
        </Alert>
      )}
      {/* The other types are shared as a code, a post or an embed, not by pasting their link. */}
      {distribution.type === "link" && distribution.access === "anyone" && (
        <DistributionLink link={distribution.link} />
      )}
      {!isDraft && <DistributionStats surveyId={surveyId} distributionId={distributionId} />}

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

      <ConfirmationModal
        open={isPauseOpen}
        setOpen={setIsPauseOpen}
        title={t("workspace.surveys.distributions.pause_title")}
        description={t("workspace.surveys.distributions.close_live_description")}
        body={null}
        buttonText={t("workspace.surveys.distributions.pause")}
        buttonLoading={move.isPending}
        onConfirm={() => handleMove("pause")}
      />
    </PageContentWrapper>
  );
};
