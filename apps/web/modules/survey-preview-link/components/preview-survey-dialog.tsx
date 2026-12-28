"use client";

import { CopyIcon, EyeIcon, LockIcon, RefreshCwIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TSurveyStatus } from "@formbricks/types/surveys/types";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import {
  useResetSurveyPreviewLink,
  useSetSurveyPreviewLinkEnabled,
  useSurveyPreviewLink,
} from "@/modules/survey-preview-link/hooks/use-survey-preview-link";
import { getSurveyBadgeStatus } from "@/modules/survey/lib/status-change";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Input } from "@/modules/ui/components/input";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { getStatusBadge } from "@/modules/ui/components/survey-status-indicator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipRenderer,
  TooltipTrigger,
} from "@/modules/ui/components/tooltip";

interface PreviewSurveyDialogProps {
  open: boolean;
  setOpen: (open: boolean) => void;
  survey: {
    id: string;
    name: string;
    workspaceId: string;
    status: TSurveyStatus;
    publishOn?: Date | string | null;
    archivedAt?: Date | string | null;
  };
  /** May see the survey but not change it: everything shows, only the link stays as it is. */
  isReadOnly: boolean;
}

/** *Preview* on a survey: open it yourself, or share a link that needs no account (ADR 0119). */
export const PreviewSurveyDialog = ({
  open,
  setOpen,
  survey,
  isReadOnly,
}: Readonly<PreviewSurveyDialogProps>) => {
  const { t } = useTranslation();
  const [isResetOpen, setIsResetOpen] = useState(false);
  const previewLink = useSurveyPreviewLink({ surveyId: survey.id, enabled: open });
  const setEnabled = useSetSurveyPreviewLinkEnabled(survey.id);
  const resetLink = useResetSurveyPreviewLink(survey.id);
  const isChanging = setEnabled.isPending || resetLink.isPending;

  const showError = (error: unknown) =>
    toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));

  const handleCopy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t("common.copied_to_clipboard"));
    } catch {
      toast.error(t("common.something_went_wrong_please_try_again"));
    }
  };

  const handleReset = () =>
    resetLink.mutate(undefined, {
      onSuccess: () => {
        toast.success(t("workspace.surveys.preview_link.link_reset"));
        setIsResetOpen(false);
      },
      onError: showError,
    });

  const renderLinkPanel = (link: string) => (
    <div className="w-full space-y-3 p-4">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          value={link}
          aria-label={t("workspace.surveys.preview_link.address")}
          onFocus={(event) => event.target.select()}
        />
        <Button variant="secondary" onClick={() => void handleCopy(link)}>
          <CopyIcon />
          {t("common.copy")}
        </Button>
      </div>
      <p className="text-xs text-slate-500">{t("workspace.surveys.preview_link.who_can_open")}</p>
      <TooltipRenderer
        shouldRender={isReadOnly}
        tooltipContent={t("workspace.surveys.preview_link.read_only")}
        triggerClass="inline-block"
        focusableTrigger>
        <Button
          variant="ghost"
          size="sm"
          className="-ml-3"
          disabled={isReadOnly || isChanging}
          onClick={() => setIsResetOpen(true)}>
          {isReadOnly ? <LockIcon /> : <RefreshCwIcon />}
          {t("workspace.surveys.preview_link.reset")}
        </Button>
      </TooltipRenderer>
    </div>
  );

  const renderShareLink = () => {
    // Before the data: a failed read keeps the last address, which a reset may have ended.
    if (previewLink.isError) {
      return (
        <Alert variant="error" size="small">
          <AlertDescription>
            {getV3ApiErrorMessage(previewLink.error, t("common.something_went_wrong_please_try_again"))}
          </AlertDescription>
          <AlertButton loading={previewLink.isFetching} onClick={() => void previewLink.refetch()}>
            {t("common.try_again")}
          </AlertButton>
        </Alert>
      );
    }
    if (previewLink.data) {
      const { enabled, link } = previewLink.data;
      return (
        <div className="flex items-start gap-2">
          <AdvancedOptionToggle
            htmlId={`preview-link-${survey.id}`}
            // While a change is on its way the switch shows it; a failed one puts it back.
            isChecked={setEnabled.isPending ? setEnabled.variables : enabled}
            onToggle={(next) => setEnabled.mutate(next, { onError: showError })}
            disabled={isReadOnly || isChanging}
            title={t("workspace.surveys.preview_link.share")}
            description={t("workspace.surveys.preview_link.share_description")}
            customContainerClass="min-w-0 flex-1 p-1"
            childBorder>
            {link && renderLinkPanel(link)}
          </AdvancedOptionToggle>
          {isReadOnly && (
            <TooltipRenderer
              tooltipContent={t("workspace.surveys.preview_link.read_only")}
              triggerClass="mt-3 rounded-sm"
              focusableTrigger>
              <LockIcon
                className="size-4 text-slate-500"
                aria-label={t("workspace.surveys.preview_link.read_only")}
              />
            </TooltipRenderer>
          )}
        </div>
      );
    }
    return (
      <div className="flex items-center gap-3 p-1" aria-busy="true">
        <Skeleton className="h-6 w-11 shrink-0" />
        <div className="w-full space-y-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-4/5" />
        </div>
      </div>
    );
  };

  return (
    <>
      <Dialog open={open && !isResetOpen} onOpenChange={setOpen}>
        <DialogContent width="narrow">
          <DialogHeader>
            <EyeIcon />
            <DialogTitle>{t("workspace.surveys.preview_link.title")}</DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {`${survey.name} · ${getStatusBadge(getSurveyBadgeStatus(survey), t).label}`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>{renderShareLink()}</DialogBody>
          <DialogFooter>
            <TooltipProvider>
              <Tooltip>
                {/* On the link itself, not a wrapper, so a screen reader reads the hint as its description. */}
                <TooltipTrigger asChild>
                  <Button variant="secondary" asChild>
                    <a
                      href={`/workspaces/${survey.workspaceId}/surveys/${survey.id}/preview`}
                      target="_blank"
                      rel="noopener noreferrer">
                      {t("workspace.surveys.preview_link.open")}
                      <SquareArrowOutUpRightIcon />
                    </a>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t("workspace.surveys.preview_link.open_hint")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <Button onClick={() => setOpen(false)}>{t("common.done")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmationModal
        open={open && isResetOpen}
        setOpen={setIsResetOpen}
        Icon={RefreshCwIcon}
        title={t("workspace.surveys.preview_link.reset_title")}
        description={t("workspace.surveys.preview_link.reset_description")}
        body={t("workspace.surveys.preview_link.reset_body")}
        buttonText={t("workspace.surveys.preview_link.reset")}
        buttonLoading={resetLink.isPending}
        onConfirm={handleReset}
      />
    </>
  );
};
