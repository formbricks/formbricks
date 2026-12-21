"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { zPatchDistributionRequest } from "@formbricks/api-v3-schemas";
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
import { FormControl, FormError, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";

// The contract's cap, so the dialog says what the API would refuse.
const NAME_MAX_LENGTH = zPatchDistributionRequest.shape.name.unwrap().maxLength ?? 100;

interface RenameDistributionDialogProps {
  initialName: string;
  onClose: () => void;
  /** Saves the name; a rejection keeps the dialog open (the caller toasts why). */
  onSubmit: (name: string) => Promise<void>;
}

export const RenameDistributionDialog = ({
  initialName,
  onClose,
  onSubmit,
}: Readonly<RenameDistributionDialogProps>) => {
  const { t } = useTranslation();
  const schema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, t("workspace.surveys.distributions.name_required"))
          .max(NAME_MAX_LENGTH, t("workspace.surveys.distributions.name_too_long")),
      }),
    [t]
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    mode: "onChange",
    defaultValues: { name: initialName },
  });

  const isSubmitting = form.formState.isSubmitting;
  const dismiss = () => {
    if (!isSubmitting) onClose();
  };

  const submit: SubmitHandler<z.infer<typeof schema>> = async ({ name }) => {
    try {
      await onSubmit(name);
      onClose();
    } catch {
      // The caller said why; the name stays for another try.
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent width="narrow">
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.distributions.rename_title")}</DialogTitle>
          <DialogDescription>{t("workspace.surveys.distributions.rename_description")}</DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={form.handleSubmit(submit)} noValidate className="flex flex-col gap-4">
            <DialogBody>
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("common.name")}</FormLabel>
                    <FormControl>
                      <Input {...field} />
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
                {t("common.rename")}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};
