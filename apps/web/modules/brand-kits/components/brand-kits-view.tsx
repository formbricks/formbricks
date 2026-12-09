"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import type { TFeatureAccess } from "@/modules/entitlements/lib/feature-access-types";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { Button } from "@/modules/ui/components/button";
import { Dialog, DialogContent, DialogTitle } from "@/modules/ui/components/dialog";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { UpsellInline } from "@/modules/upsell/components/upsell-inline";
import {
  useBrandKits,
  useCreateBrandKit,
  useDuplicateBrandKit,
  useSetOrganizationDefaultBrandKit,
} from "../hooks/use-brand-kits";
import { brandKitEditorPath } from "../lib/routes";
import { needsOrganizationDefault } from "../lib/settings";
import type { TBrandKitSummary } from "../types";
import { BrandKitCard } from "./brand-kit-card";
import { BrandKitDeleteDialog } from "./brand-kit-delete-dialog";
import { BrandKitNameDialog } from "./brand-kit-name-dialog";

interface BrandKitsViewProps {
  organizationId: string;
  /**
   * Brand kits access: "on" allows more than one kit, "upsell" offers it when a second kit is asked for,
   * "hidden" keeps the one kit every plan has without an offer.
   */
  brandKitsAccess: TFeatureAccess;
  isFormbricksCloud: boolean;
  /** Whether link surveys show kit favicons (`getRemoveBrandingPermission`); the cards follow it. */
  isRemoveBrandingAllowed: boolean;
}

/** Which dialog is open. Holds the kit itself: the dialogs only read its id and name. */
type TOpenDialog =
  | { kind: "create" }
  | { kind: "upgrade" }
  | { kind: "delete"; kit: TBrandKitSummary }
  | { kind: "organizationDefault"; kit: TBrandKitSummary }
  | null;

export const BrandKitsView = ({
  organizationId,
  brandKitsAccess,
  isFormbricksCloud,
  isRemoveBrandingAllowed,
}: Readonly<BrandKitsViewProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: kits, error, isError, isLoading, refetch } = useBrandKits({ organizationId });
  const create = useCreateBrandKit({ organizationId });
  const duplicate = useDuplicateBrandKit({ organizationId });
  const makeOrganizationDefault = useSetOrganizationDefaultBrandKit({ organizationId });
  const [openDialog, setOpenDialog] = useState<TOpenDialog>(null);

  const isMultipleKitsAllowed = brandKitsAccess === "on";
  // Every plan has one kit. A second one is offered only while brand kits are for sale.
  const showUpgrade = () => {
    if (brandKitsAccess === "upsell") {
      setOpenDialog({ kind: "upgrade" });
      return;
    }
    toast.error(t("workspace.settings.brand_kits.one_kit_on_your_plan"));
  };
  const handleNewKit = () => {
    // Every plan has one kit; the server decides again on create.
    if (!isMultipleKitsAllowed && (kits?.length ?? 0) > 0) {
      showUpgrade();
      return;
    }
    setOpenDialog({ kind: "create" });
  };

  const handleCreate = async (name: string) => {
    try {
      const kit = await create.mutateAsync({ name });
      router.push(brandKitEditorPath(organizationId, kit.id));
    } catch (createError) {
      if (createError instanceof V3ApiError && createError.code === "brand_kits_plan_required") {
        // Replaces the name dialog; rejecting keeps the name dialog from closing over it.
        showUpgrade();
        throw createError;
      }
      toast.error(getV3ApiErrorMessage(createError, t("workspace.settings.brand_kits.create_failed")));
      throw createError;
    }
  };

  const handleDuplicate = async (kit: TBrandKitSummary) => {
    if (!isMultipleKitsAllowed) {
      showUpgrade();
      return;
    }
    try {
      const copy = await duplicate.mutateAsync({ brandKitId: kit.id });
      toast.success(t("workspace.settings.brand_kits.duplicated", { name: copy.name }));
    } catch (duplicateError) {
      if (duplicateError instanceof V3ApiError && duplicateError.code === "brand_kits_plan_required") {
        showUpgrade();
        return;
      }
      toast.error(getV3ApiErrorMessage(duplicateError, t("workspace.settings.brand_kits.duplicate_failed")));
    }
  };

  const handleMakeOrganizationDefault = async (kit: TBrandKitSummary) => {
    setOpenDialog(null);
    try {
      await makeOrganizationDefault.mutateAsync({ brandKitId: kit.id });
      toast.success(t("workspace.settings.brand_kits.organization_default_set", { name: kit.name }));
    } catch (defaultError) {
      toast.error(
        getV3ApiErrorMessage(defaultError, t("workspace.settings.brand_kits.organization_default_failed"))
      );
    }
  };

  return (
    <SettingsCard
      title={t("workspace.settings.brand_kits.title")}
      description={t("workspace.settings.brand_kits.description")}
      cta={
        <Button size="sm" className="shrink-0" disabled={!kits} onClick={handleNewKit}>
          <PlusIcon aria-hidden="true" />
          {t("workspace.settings.brand_kits.new_kit")}
        </Button>
      }>
      {isError && (
        <Alert variant="error">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {getV3ApiErrorMessage(error, t("workspace.settings.brand_kits.load_failed"))}
            <Button variant="secondary" size="sm" onClick={() => refetch()}>
              {t("common.try_again")}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {isLoading && (
        <div className="grid gap-4 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-48 rounded-xl" />
          ))}
        </div>
      )}
      {kits?.length === 0 && (
        <p className="py-6 text-center text-sm text-slate-500">
          {t("workspace.settings.brand_kits.empty_state")}
        </p>
      )}
      {kits && kits.length > 0 && (
        <ul className="grid gap-4 pb-4 sm:grid-cols-2 lg:grid-cols-3">
          {kits.map((kit) => (
            <li key={kit.id}>
              <BrandKitCard
                organizationId={organizationId}
                kit={kit}
                onDuplicate={(target) => void handleDuplicate(target)}
                onDelete={(target) => setOpenDialog({ kind: "delete", kit: target })}
                onMakeOrganizationDefault={(target) =>
                  setOpenDialog({ kind: "organizationDefault", kit: target })
                }
                isRemoveBrandingAllowed={isRemoveBrandingAllowed}
              />
            </li>
          ))}
        </ul>
      )}
      {/* Nothing to fix, so an info note after the kits rather than a warning above them. */}
      {kits && needsOrganizationDefault(kits) && (
        <Alert variant="info" className="mb-4">
          <AlertTitle>{t("workspace.settings.brand_kits.no_organization_default_title")}</AlertTitle>
          <AlertDescription>
            {t("workspace.settings.brand_kits.no_organization_default_description")}
          </AlertDescription>
        </Alert>
      )}

      {openDialog?.kind === "organizationDefault" && (
        // Switching only changes the kit new workspaces start with, which the switch alone doesn't say.
        <AlertDialog
          open
          setOpen={(open) => !open && setOpenDialog(null)}
          headerText={t("workspace.settings.brand_kits.organization_default_confirm_title", {
            name: openDialog.kit.name,
          })}
          mainText={t("workspace.settings.brand_kits.organization_default_confirm_description", {
            name: openDialog.kit.name,
          })}
          confirmBtnLabel={t("workspace.settings.brand_kits.make_organization_default")}
          declineBtnLabel={t("common.cancel")}
          onDecline={() => setOpenDialog(null)}
          onConfirm={() => void handleMakeOrganizationDefault(openDialog.kit)}
        />
      )}
      {openDialog?.kind === "create" && (
        <BrandKitNameDialog
          title={t("workspace.settings.brand_kits.new_kit")}
          description={t("workspace.settings.brand_kits.new_kit_description")}
          submitLabel={t("common.create")}
          onClose={() => setOpenDialog(null)}
          onSubmit={handleCreate}
        />
      )}
      {openDialog?.kind === "delete" && (
        <BrandKitDeleteDialog
          organizationId={organizationId}
          kit={openDialog.kit}
          onClose={() => setOpenDialog(null)}
        />
      )}
      {openDialog?.kind === "upgrade" && (
        <Dialog open onOpenChange={(open) => !open && setOpenDialog(null)}>
          <DialogContent>
            <div className="flex flex-col gap-4">
              <DialogTitle>{t("workspace.settings.brand_kits.upgrade_title")}</DialogTitle>
              {/* Only owners and managers reach this page, so the upsell always carries its button. */}
              <UpsellInline
                feature="brand-kits"
                organizationId={organizationId}
                isFormbricksCloud={isFormbricksCloud}
                isOwnerOrManager
                description={t("workspace.settings.brand_kits.upsell_description")}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </SettingsCard>
  );
};
