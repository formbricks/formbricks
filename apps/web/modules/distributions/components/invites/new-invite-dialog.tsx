"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { copyToClipboard } from "@/lib/utils/clipboard";
import { SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH } from "@/modules/survey-invites/lib/limits";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import {
  FormControl,
  FormDescription,
  FormError,
  FormField,
  FormItem,
  FormLabel,
} from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { useLinkInviteActions } from "../../hooks/use-link-invites";
import { getInviteErrorMessage } from "../../lib/invite-error-message";

interface NewInviteDialogProps {
  surveyId: string;
  distributionId: string;
  onClose: () => void;
}

/** One invite on the Link, with the creator's own reference if they give one; its link goes to the clipboard. */
export const NewInviteDialog = ({ surveyId, distributionId, onClose }: Readonly<NewInviteDialogProps>) => {
  const { t } = useTranslation();
  const { create } = useLinkInviteActions(surveyId);
  const schema = useMemo(
    () =>
      z.object({
        externalReference: z
          .string()
          .trim()
          .max(
            SURVEY_INVITE_EXTERNAL_REFERENCE_MAX_LENGTH,
            t("workspace.surveys.distributions.invites.external_reference_too_long")
          ),
      }),
    [t]
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    mode: "onChange",
    defaultValues: { externalReference: "" },
  });

  const isSubmitting = form.formState.isSubmitting;
  const dismiss = () => {
    if (!isSubmitting) onClose();
  };

  const submit: SubmitHandler<z.infer<typeof schema>> = async ({ externalReference }) => {
    try {
      const [made] = await create.mutateAsync({
        surveyId,
        distributionId,
        invites: [externalReference ? { externalReference } : {}],
      });
      const copied = made.link ? await copyToClipboard(made.link) : false;
      if (!made.created) toast.success(t("workspace.surveys.distributions.invites.toast_invite_exists"));
      else if (copied)
        toast.success(t("workspace.surveys.distributions.invites.toast_invite_created_copied"));
      else toast.success(t("workspace.surveys.distributions.invites.toast_invite_created"));
      if (made.link && !copied) toast.error(t("common.failed_to_copy_to_clipboard"));
      onClose();
    } catch (error) {
      toast.error(getInviteErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.distributions.invites.new_invite")}</DialogTitle>
          <DialogDescription>
            {t("workspace.surveys.distributions.invites.new_invite_description")}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={form.handleSubmit(submit)} noValidate className="flex flex-col gap-4">
            <DialogBody>
              <FormField
                control={form.control}
                name="externalReference"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      {t("workspace.surveys.distributions.invites.external_reference_optional")}
                    </FormLabel>
                    <FormDescription>
                      {t("workspace.surveys.distributions.invites.external_reference_help")}
                    </FormDescription>
                    <FormControl>
                      <Input
                        {...field}
                        placeholder={t(
                          "workspace.surveys.distributions.invites.external_reference_placeholder"
                        )}
                      />
                    </FormControl>
                    <FormError />
                  </FormItem>
                )}
              />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={dismiss} disabled={isSubmitting}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" loading={isSubmitting}>
                {t("workspace.surveys.distributions.invites.create_and_copy_link")}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};
