"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueries, useQuery } from "@tanstack/react-query";
import { AlertCircleIcon, Loader2, MousePointerClickIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Controller, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { QUERY_RETRY } from "@/modules/api/lib/query-client";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { fetchSurveyBrandKit, fetchWorkspaceBrandKits } from "@/modules/brand-kits/lib/api-client";
import { brandKitKeys } from "@/modules/brand-kits/lib/query";
import { distributionKeys, listDistributions } from "@/modules/distributions/lib/api-client";
import { copySurvey } from "@/modules/survey/list/lib/api-client";
import {
  getBrandKitCopyNotice,
  getCopyTargetBrandKitNotices,
} from "@/modules/survey/list/lib/brand-kit-notice";
import { getCustomCssCopyNotice } from "@/modules/survey/list/lib/custom-css-notice";
import {
  getCopySourceDistributionNotice,
  getDistributionCopyNotice,
} from "@/modules/survey/list/lib/distribution-notice";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { workspaceListQueryOptions } from "@/modules/workspaces/lib/workspaces-query";

interface CopySurveyModalProps {
  open: boolean;
  setOpen: (value: boolean) => void;
  surveyId: string;
  currentWorkspaceId: string;
  organizationId: string;
}

const ZCopySurveyFormValidation = z.object({
  workspaceIds: z.array(z.string()).min(1),
});

type TCopySurveyFormData = z.infer<typeof ZCopySurveyFormValidation>;

export const CopySurveyModal = ({
  open,
  setOpen,
  surveyId,
  currentWorkspaceId,
  organizationId,
}: Readonly<CopySurveyModalProps>) => {
  const { t } = useTranslation();
  // The workspaces the caller can copy into: writable ones, other than the survey's own. The surveys
  // layout's client has no house defaults, so the query carries the retry rule itself.
  const workspacesQuery = useQuery({
    ...workspaceListQueryOptions(organizationId, "write"),
    ...QUERY_RETRY,
    enabled: open,
    select: (items) =>
      items.filter((w) => w.id !== currentWorkspaceId).sort((a, b) => a.name.localeCompare(b.name)),
  });
  const workspaces = workspacesQuery.data ?? [];
  const workspacesLoading = workspacesQuery.isLoading;

  const form = useForm<TCopySurveyFormData>({
    resolver: zodResolver(ZCopySurveyFormValidation),
    defaultValues: { workspaceIds: [] },
  });

  useEffect(() => {
    if (open) form.reset({ workspaceIds: [] });
  }, [open, form]);

  // ENG-7664: say before the copy where the survey's kit can't be used, and which kit the copy gets
  // there instead. A failed read just shows no notice; the copy still decides, and its toast says so.
  const selectedWorkspaceIds = form.watch("workspaceIds");
  const sourceKitQuery = useQuery({
    queryKey: brandKitKeys.survey(surveyId),
    queryFn: ({ signal }) => fetchSurveyBrandKit({ surveyId, signal }),
    enabled: open,
    ...QUERY_RETRY,
  });
  const targetKitQueries = useQueries({
    queries: selectedWorkspaceIds.map((workspaceId) => ({
      queryKey: brandKitKeys.workspaceList(workspaceId),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchWorkspaceBrandKits({ workspaceId, signal }),
      enabled: open,
      ...QUERY_RETRY,
    })),
  });
  const brandKitNotices = getCopyTargetBrandKitNotices(
    {
      sourceKitId: sourceKitQuery.data?.id,
      targets: selectedWorkspaceIds.map((workspaceId, index) => ({
        workspaceName: workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId,
        kits: targetKitQueries[index]?.data,
      })),
    },
    t
  );

  // ENG-8355: say before the copy that only the Survey link comes along. The Survey link is listed first,
  // so two rows, archived ones included, tell whether there is another. A failed read shows no notice.
  const sourceDistributionsQuery = useQuery({
    queryKey: [...distributionKeys.lists(surveyId), { firstTwo: true }],
    queryFn: ({ signal }) => listDistributions({ surveyId, showArchived: true, limit: 2, signal }),
    enabled: open,
    ...QUERY_RETRY,
  });
  const distributionNotice = getCopySourceDistributionNotice(sourceDistributionsQuery.data?.data, t);

  useEffect(() => {
    if (!workspacesQuery.error) return;
    logger.error({ err: loggableError(workspacesQuery.error) });
    toast.error(
      getV3ApiErrorMessage(workspacesQuery.error, t("common.something_went_wrong_please_try_again"))
    );
  }, [workspacesQuery.error, t]);

  const onSubmit = async (data: TCopySurveyFormData) => {
    const settled = await Promise.allSettled(
      data.workspaceIds.map((targetWorkspaceId) => copySurvey({ surveyId, targetWorkspaceId }))
    );

    let successCount = 0;
    const errorsIndexes: number[] = [];

    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled") {
        successCount++;
      } else {
        errorsIndexes.push(index);
        logger.error({ err: loggableError(outcome.reason) });
      }
    });

    const errorCount = errorsIndexes.length;

    if (successCount > 0) {
      if (errorCount === 0) {
        toast.success(t("workspace.surveys.copy_survey_success"));
      } else {
        toast.error(
          t("workspace.surveys.copy_survey_partially_success", {
            success: successCount,
            error: errorCount,
          }),
          {
            icon: <AlertCircleIcon className="h-5 w-5 text-orange-500" />,
          }
        );
      }
    }

    // A copy can succeed without the source's custom CSS (destination plan, or CSS that no longer
    // passes); say so per workspace instead of letting the success toast imply it came along.
    settled.forEach((outcome, index) => {
      if (outcome.status !== "fulfilled") return;
      const customCssNotice = getCustomCssCopyNotice(outcome.value, t);
      if (!customCssNotice) return;
      const targetWorkspaceId = data.workspaceIds[index];
      const workspaceName = workspaces.find((w) => w.id === targetWorkspaceId)?.name ?? targetWorkspaceId;
      toast.error(`[${workspaceName}] - ${customCssNotice}`, { duration: 8000 });
    });

    // A copy whose source's brand kit isn't available in the target uses the target's default kit
    // (ENG-7664). The dialog said so before the copy; the toast confirms what the copy did. The notice
    // names the workspace itself.
    settled.forEach((outcome) => {
      if (outcome.status !== "fulfilled") return;
      const brandKitNotice = getBrandKitCopyNotice(outcome.value, t);
      if (brandKitNotice) toast(brandKitNotice, { duration: 8000 });
    });

    // The same for every target, so said once.
    const distributionCopyNotice = settled
      .map((outcome) => (outcome.status === "fulfilled" ? getDistributionCopyNotice(outcome.value, t) : null))
      .find(Boolean);
    if (distributionCopyNotice) toast(distributionCopyNotice, { duration: 8000 });

    errorsIndexes.forEach((index, idx) => {
      const targetWorkspaceId = data.workspaceIds[index];
      const workspaceName = workspaces.find((w) => w.id === targetWorkspaceId)?.name ?? targetWorkspaceId;
      const outcome = settled[index];
      const errorMessage =
        outcome.status === "rejected"
          ? getV3ApiErrorMessage(outcome.reason, t("workspace.surveys.copy_survey_error"))
          : t("workspace.surveys.copy_survey_error");
      toast.error(`[${workspaceName}] - ${errorMessage}`, {
        duration: 2000 + 2000 * idx,
      });
    });

    if (successCount > 0) {
      setOpen(false);
    }
  };

  const workspaceOptions = workspaces.map((w) => ({ value: w.id, label: w.name }));

  let body: ReactNode;
  if (workspacesLoading) {
    body = (
      <div className="relative flex h-full min-h-96 w-full items-center justify-center bg-white pb-12">
        <Loader2 className="animate-spin" />
      </div>
    );
  } else if (workspaces.length === 0) {
    body = (
      <div className="text-sm text-slate-600">{t("workspace.surveys.no_other_workspaces_available")}</div>
    );
  } else {
    body = (
      <form onSubmit={form.handleSubmit(onSubmit)} className="flex min-h-full w-full flex-col bg-white">
        <div className="mb-2 flex-1 space-y-2">
          <Label>{t("workspace.surveys.copy_survey_target_workspaces_label")}</Label>
          <Controller
            control={form.control}
            name="workspaceIds"
            render={({ field }) => (
              <MultiSelect
                options={workspaceOptions}
                value={field.value}
                onChange={field.onChange}
                placeholder={t("workspace.surveys.copy_survey_select_workspaces_placeholder")}
              />
            )}
          />
          {distributionNotice && (
            <Alert variant="info">
              <AlertDescription>{distributionNotice}</AlertDescription>
            </Alert>
          )}
          {brandKitNotices.length > 0 && (
            <Alert variant="info">
              <AlertDescription className="wrap-anywhere">
                {brandKitNotices.map((notice) => (
                  <p key={notice}>{notice}</p>
                ))}
              </AlertDescription>
            </Alert>
          )}
        </div>
        <div className="sticky bottom-0 flex justify-end space-x-2 bg-white pt-4">
          <Button
            type="button"
            onClick={() => setOpen(false)}
            variant="secondary"
            disabled={form.formState.isSubmitting}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            loading={form.formState.isSubmitting}
            disabled={form.watch("workspaceIds").length === 0}>
            {t("workspace.surveys.copy_survey")}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[600px]">
        <DialogHeader>
          <MousePointerClickIcon />
          <DialogTitle>{t("workspace.surveys.copy_survey")}</DialogTitle>
          <DialogDescription>{t("workspace.surveys.copy_survey_description")}</DialogDescription>
        </DialogHeader>

        <DialogBody className="m-0">{body}</DialogBody>
      </DialogContent>
    </Dialog>
  );
};
