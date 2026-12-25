"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { saveBlobAsFile } from "@/lib/utils/file-download";
import { SURVEY_INVITES_MAX_ROWS_PER_CREATE } from "@/modules/survey-invites/lib/limits";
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
import { Input } from "@/modules/ui/components/input";
import { useLinkInviteActions } from "../../hooks/use-link-invites";
import { buildInviteLinksCsv } from "../../lib/invite-csv";
import { getInviteErrorMessage } from "../../lib/invite-error-message";
import { getFirstInviteExpiryDay, getInviteExpiry } from "../../lib/invite-expiry";

interface GenerateInviteLinksDialogProps {
  surveyId: string;
  distributionId: string;
  onClose: () => void;
}

/**
 * A number of invites without a contact, up to one create call's worth, downloaded as a CSV of their
 * links. Needs no licence: it is what single-use links gave Community Edition.
 */
export const GenerateInviteLinksDialog = ({
  surveyId,
  distributionId,
  onClose,
}: Readonly<GenerateInviteLinksDialogProps>) => {
  const { t, i18n } = useTranslation();
  const { create } = useLinkInviteActions(surveyId);
  const schema = useMemo(
    () =>
      z.object({
        count: z.coerce
          .number({ error: t("workspace.surveys.distributions.invites.number_of_links_invalid") })
          .int(t("workspace.surveys.distributions.invites.number_of_links_invalid"))
          .min(1, t("workspace.surveys.distributions.invites.number_of_links_invalid"))
          .max(
            SURVEY_INVITES_MAX_ROWS_PER_CREATE,
            t("workspace.surveys.distributions.invites.number_of_links_invalid")
          ),
        expiryDay: z.date().nullable(),
      }),
    [t]
  );
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    mode: "onChange",
    defaultValues: { count: 100, expiryDay: null },
  });

  const isSubmitting = form.formState.isSubmitting;
  const dismiss = () => {
    if (!isSubmitting) onClose();
  };

  const submit: SubmitHandler<z.output<typeof schema>> = async ({ count, expiryDay }) => {
    const expiresAt = getInviteExpiry(expiryDay);
    try {
      const made = await create.mutateAsync({
        surveyId,
        distributionId,
        invites: Array.from({ length: count }, () => (expiresAt ? { expiresAt } : {})),
      });
      saveBlobAsFile(
        new Blob([buildInviteLinksCsv(made)], { type: "text/csv;charset=utf-8" }),
        `invite-links-${distributionId}.csv`
      );
      toast.success(
        t("workspace.surveys.distributions.invites.toast_links_generated", { count: made.length })
      );
      onClose();
    } catch (error) {
      toast.error(getInviteErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.distributions.invites.generate_title")}</DialogTitle>
          <DialogDescription>
            {t("workspace.surveys.distributions.invites.generate_description")}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={form.handleSubmit(submit)} noValidate className="flex flex-col gap-4">
            <DialogBody className="flex flex-col gap-6">
              <FormField
                control={form.control}
                name="count"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("workspace.surveys.distributions.invites.number_of_links")}</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={1}
                        max={SURVEY_INVITES_MAX_ROWS_PER_CREATE}
                        className="w-32"
                        name={field.name}
                        ref={field.ref}
                        onBlur={field.onBlur}
                        value={
                          typeof field.value === "number" || typeof field.value === "string"
                            ? field.value
                            : ""
                        }
                        onChange={(event) => field.onChange(event.target.value)}
                      />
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
                {t("workspace.surveys.distributions.invites.generate_and_download")}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};
