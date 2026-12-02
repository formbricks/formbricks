"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMemo } from "react";
import { FormProvider, type SubmitHandler, useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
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
import { type TBrandKitNameForm, getBrandKitNameFormSchema } from "../lib/validate-name";

interface BrandKitNameDialogProps {
  title: string;
  description: string;
  submitLabel: string;
  initialName?: string;
  onClose: () => void;
  /** Saves the name; a rejection keeps the dialog open (the caller toasts why). */
  onSubmit: (name: string) => Promise<void>;
}

/** Names a new kit, or renames one. */
export const BrandKitNameDialog = ({
  title,
  description,
  submitLabel,
  initialName = "",
  onClose,
  onSubmit,
}: Readonly<BrandKitNameDialogProps>) => {
  const { t } = useTranslation();
  const schema = useMemo(() => getBrandKitNameFormSchema(t), [t]);
  const form = useForm<TBrandKitNameForm>({
    resolver: zodResolver(schema),
    mode: "onChange",
    defaultValues: { name: initialName },
  });

  // A pending save keeps the dialog up: its completion closes whatever dialog the caller shows by then.
  const isSubmitting = form.formState.isSubmitting;
  const dismiss = () => {
    if (!isSubmitting) onClose();
  };

  const submit: SubmitHandler<TBrandKitNameForm> = async ({ name }) => {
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
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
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
                      <Input {...field} placeholder={t("workspace.settings.brand_kits.name_placeholder")} />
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
                {submitLabel}
              </Button>
            </DialogFooter>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
};
