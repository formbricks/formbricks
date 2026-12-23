"use client";

import { useId, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { useBrandKits, useDeleteBrandKit } from "../hooks/use-brand-kits";
import {
  type TBrandKitDeleteUsage,
  getDeleteUsageFromRefusal,
  getDeleteUsageFromSummary,
  getReplacementOptions,
  isBrandKitInUse,
} from "../lib/display";
import type { TBrandKitUsage } from "../lib/kit-errors";
import type { TBrandKitSummary } from "../types";

interface BrandKitDeleteDialogProps {
  organizationId: string;
  kit: TBrandKitSummary;
  onClose: () => void;
}

/**
 * Delete from the card menu. A kit nothing uses is deleted after a confirm. A kit in use asks which other
 * kit its surveys, workflows and workspaces switch to, and the Organization default moves there too, so no survey is
 * left without a look; delete stays disabled until one is picked. The list's own counts are only a hint,
 * so the server always decides: a kit that turns out to be in use answers what uses it, and the dialog
 * then asks for the replacement.
 */
export const BrandKitDeleteDialog = ({
  organizationId,
  kit,
  onClose,
}: Readonly<BrandKitDeleteDialogProps>) => {
  const { t } = useTranslation();
  const labelId = useId();
  const remove = useDeleteBrandKit({ organizationId });
  const { data: kits } = useBrandKits({ organizationId });
  const [refusedUsage, setRefusedUsage] = useState<TBrandKitUsage | null>(null);
  const [replacementId, setReplacementId] = useState("");

  const usage: TBrandKitDeleteUsage = refusedUsage
    ? getDeleteUsageFromRefusal(refusedUsage)
    : getDeleteUsageFromSummary(kit);
  const inUse = isBrandKitInUse(usage);
  const options = getReplacementOptions(kits, kit.id);
  const replacement = options.find(({ id }) => id === replacementId);

  const handleDelete = () => {
    remove.mutate(
      { brandKitId: kit.id, replacementBrandKitId: inUse ? replacement?.id : undefined },
      {
        onSuccess: () => {
          toast.success(t("workspace.settings.brand_kits.deleted"));
          onClose();
        },
        onError: (error) => {
          if (error instanceof V3ApiError && error.code === "brand_kit_in_use" && error.details) {
            setRefusedUsage(error.details as TBrandKitUsage);
            return;
          }
          toast.error(getV3ApiErrorMessage(error, t("workspace.settings.brand_kits.delete_failed")));
        },
      }
    );
  };

  return (
    <DeleteDialog
      open
      setOpen={(open) => !open && onClose()}
      deleteWhat={kit.name}
      buttonLabel={t("common.delete_what", { deleteWhat: t("common.mid_sentence.brand_kit") })}
      text={
        inUse
          ? t("workspace.settings.brand_kits.delete_in_use_text", { name: kit.name })
          : t("workspace.settings.brand_kits.delete_confirmation", { name: kit.name })
      }
      onDelete={handleDelete}
      isDeleting={remove.isPending}
      disabled={inUse && !replacement}>
      {inUse && (
        <div className="mt-4 space-y-4 text-sm text-slate-700">
          <ul className="list-disc pl-5">
            {usage.surveyCount > 0 && (
              <li>{t("workspace.settings.brand_kits.survey_count", { count: usage.surveyCount })}</li>
            )}
            {usage.workflowCount > 0 && (
              <li>{t("workspace.settings.brand_kits.workflow_count", { count: usage.workflowCount })}</li>
            )}
            {usage.popupCount > 0 && (
              <li>{t("workspace.settings.brand_kits.popup_count", { count: usage.popupCount })}</li>
            )}
            {usage.workspaceNames.length > 0 && (
              <li>
                {t("workspace.settings.brand_kits.default_of_workspaces")} {usage.workspaceNames.join(", ")}
              </li>
            )}
            {usage.isOrganizationDefault && (
              <li>{t("workspace.settings.brand_kits.organization_default")}</li>
            )}
          </ul>
          {options.length === 0 ? (
            <Alert variant="warning">
              <AlertTitle>{t("workspace.settings.brand_kits.no_replacement_title")}</AlertTitle>
              <AlertDescription>
                {t("workspace.settings.brand_kits.no_replacement_description")}
              </AlertDescription>
            </Alert>
          ) : (
            <div className="space-y-2">
              <Label id={labelId}>{t("workspace.settings.brand_kits.replacement_label")}</Label>
              <Select value={replacementId} onValueChange={setReplacementId} disabled={remove.isPending}>
                <SelectTrigger aria-labelledby={labelId}>
                  <SelectValue placeholder={t("workspace.settings.brand_kits.replacement_placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  {options.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {usage.isOrganizationDefault && (
                <p className="text-slate-500">
                  {t("workspace.settings.brand_kits.replacement_becomes_organization_default")}
                </p>
              )}
              {replacement?.availability === "workspaces" && (
                <p className="text-slate-500">
                  {t("workspace.settings.brand_kits.replacement_availability_note")}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </DeleteDialog>
  );
};
