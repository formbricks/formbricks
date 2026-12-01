"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Button } from "@/modules/ui/components/button";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { useDeleteBrandKit } from "../hooks/use-brand-kits";
import { getInUseLines } from "../lib/display";
import type { TBrandKitUsage } from "../lib/kit-errors";
import type { TBrandKitSummary } from "../types";

interface BrandKitDeleteDialogProps {
  organizationId: string;
  kit: TBrandKitSummary;
  onClose: () => void;
}

/**
 * Delete from the card menu. A kit nothing uses is deleted after a confirm. A kit in use can't be: the
 * server answers what still uses it, and the dialog lists it the way removing a language still used in
 * surveys does, with no delete button. The list's own counts are only a hint, so the server always decides.
 */
export const BrandKitDeleteDialog = ({
  organizationId,
  kit,
  onClose,
}: Readonly<BrandKitDeleteDialogProps>) => {
  const { t } = useTranslation();
  const remove = useDeleteBrandKit({ organizationId });
  const [usage, setUsage] = useState<TBrandKitUsage | null>(null);

  const handleDelete = () => {
    remove.mutate(
      { brandKitId: kit.id },
      {
        onSuccess: () => {
          toast.success(t("workspace.settings.brand_kits.deleted"));
          onClose();
        },
        onError: (error) => {
          if (error instanceof V3ApiError && error.code === "brand_kit_in_use" && error.details) {
            setUsage(error.details as TBrandKitUsage);
            return;
          }
          toast.error(getV3ApiErrorMessage(error, t("workspace.settings.brand_kits.delete_failed")));
        },
      }
    );
  };

  if (usage) {
    const lines = getInUseLines(usage);
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent width="narrow">
          <DialogHeader>
            <DialogTitle>
              {t("workspace.settings.brand_kits.cannot_delete_title", { name: kit.name })}
            </DialogTitle>
            <DialogDescription>
              {t("workspace.settings.brand_kits.cannot_delete_description")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3 text-sm text-slate-700">
            {lines.isOrganizationDefault && (
              <p>{t("workspace.settings.brand_kits.is_organization_default")}</p>
            )}
            {lines.workspaces.length > 0 && (
              <div>
                <p className="font-medium">{t("workspace.settings.brand_kits.default_of_workspaces")}</p>
                <ul className="mt-1 list-disc pl-5">
                  {lines.workspaces.map((name) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              </div>
            )}
            {lines.surveys.length > 0 && (
              <div>
                <p className="font-medium">{t("workspace.settings.brand_kits.used_by_surveys")}</p>
                <ul className="mt-1 list-disc pl-5">
                  {lines.surveys.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                {lines.moreSurveys > 0 && (
                  <p className="mt-1 text-slate-500">
                    {t("workspace.settings.brand_kits.and_more_surveys", { count: lines.moreSurveys })}
                  </p>
                )}
              </div>
            )}
            <p className="text-slate-500">{t("workspace.settings.brand_kits.switch_before_delete")}</p>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              {t("common.close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <DeleteDialog
      open
      setOpen={(open) => !open && onClose()}
      deleteWhat={kit.name}
      text={t("workspace.settings.brand_kits.delete_confirmation", { name: kit.name })}
      onDelete={handleDelete}
      isDeleting={remove.isPending}
    />
  );
};
