"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import type { TSegment } from "@formbricks/types/segment";
import { saveBlobAsFile } from "@/lib/utils/file-download";
import { getTranslatedPersonalLinkError } from "@/modules/ee/contacts/lib/personal-link-errors";
import { Button } from "@/modules/ui/components/button";
import { DatePicker } from "@/modules/ui/components/date-picker";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { FormControl, FormError, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { useLinkInviteActions } from "../../hooks/use-link-invites";
import { getInviteErrorMessage } from "../../lib/invite-error-message";
import { getFirstInviteExpiryDay, getInviteExpiry } from "../../lib/invite-expiry";

interface InviteSegmentDialogProps {
  surveyId: string;
  distributionId: string;
  segments: TSegment[];
  onClose: () => void;
}

/** An invite on the Link for every contact of a segment, downloaded as a CSV of who got which link. */
export const InviteSegmentDialog = ({
  surveyId,
  distributionId,
  segments,
  onClose,
}: Readonly<InviteSegmentDialogProps>) => {
  const { t, i18n } = useTranslation();
  const { inviteSegment } = useLinkInviteActions(surveyId);
  // A private segment is an app survey's own targeting, not a list to invite.
  const publicSegments = useMemo(() => segments.filter((segment) => !segment.isPrivate), [segments]);
  const schema = useMemo(
    () =>
      z.object({
        segmentId: z.string().min(1, t("workspace.surveys.distributions.invites.segment_required")),
        expiryDay: z.date().nullable(),
      }),
    [t]
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { segmentId: "", expiryDay: null },
  });

  const isSubmitting = form.formState.isSubmitting;
  const dismiss = () => {
    if (!isSubmitting) onClose();
  };

  const submit: SubmitHandler<z.infer<typeof schema>> = async ({ segmentId, expiryDay }) => {
    try {
      const file = await inviteSegment.mutateAsync({
        surveyId,
        distributionId,
        segmentId,
        expiresAt: getInviteExpiry(expiryDay),
      });
      saveBlobAsFile(new Blob([file.csvContent], { type: "text/csv;charset=utf-8" }), file.fileName);
      toast.success(
        t("workspace.surveys.distributions.invites.toast_segment_invited", { count: file.count })
      );
      onClose();
    } catch (error) {
      // The segment refusals arrive as a personal-link error code, shared with personal links.
      toast.error(
        getTranslatedPersonalLinkError(
          getInviteErrorMessage(error, t("common.something_went_wrong_please_try_again")),
          t
        )
      );
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.distributions.invites.invite_segment")}</DialogTitle>
          <DialogDescription>
            {t("workspace.surveys.distributions.invites.segment_description")}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={form.handleSubmit(submit)} noValidate className="flex flex-col gap-4">
            <DialogBody className="flex flex-col gap-6">
              <FormField
                control={form.control}
                name="segmentId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.segment")}</FormLabel>
                    <FormControl>
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={publicSegments.length === 0}>
                        <SelectTrigger className="w-full bg-white">
                          <SelectValue
                            placeholder={
                              publicSegments.length === 0
                                ? t("workspace.surveys.distributions.invites.no_segments")
                                : t("workspace.surveys.distributions.invites.select_segment")
                            }
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {publicSegments.map((segment) => (
                            <SelectItem key={segment.id} value={segment.id}>
                              {segment.title}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormError />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="expiryDay"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("workspace.surveys.distributions.invites.expiry_date_optional")}</FormLabel>
                    <FormControl>
                      <DatePicker
                        value={field.value ?? null}
                        locale={i18n.resolvedLanguage ?? i18n.language ?? "en-US"}
                        minDate={getFirstInviteExpiryDay()}
                        onChange={field.onChange}
                        onClear={() => field.onChange(null)}
                      />
                    </FormControl>
                  </FormItem>
                )}
              />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={dismiss} disabled={isSubmitting}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" loading={isSubmitting}>
                {t("workspace.surveys.distributions.invites.create_and_download")}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};
