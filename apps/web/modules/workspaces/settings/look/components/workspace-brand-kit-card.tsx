"use client";

import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { type TSurveyType } from "@formbricks/types/surveys/types";
import { type TWorkspace } from "@formbricks/types/workspace";
import { previewSurvey } from "@/app/lib/templates";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { BrandKitPicker } from "@/modules/brand-kits/components/brand-kit-picker";
import {
  useSetWorkspaceDefaultBrandKit,
  useWorkspaceBrandKits,
} from "@/modules/brand-kits/hooks/use-workspace-brand-kits";
import { type TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import { getPickerBrandKits, withBrandKitLook } from "@/modules/brand-kits/lib/picker";
import { brandKitEditorPath } from "@/modules/brand-kits/lib/routes";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { Button } from "@/modules/ui/components/button";
import { ThemeStylingPreviewSurvey } from "@/modules/ui/components/theme-styling-preview-survey";

interface WorkspaceBrandKitCardProps {
  workspace: TWorkspace;
  /** The Workspace default kit, as the page loaded it. */
  defaultBrandKit: TBrandKitOption;
  /** Members with Manage access pick the default kit; everyone else sees it. */
  canManage: boolean;
  /** Owners and managers can open the kit's editor. */
  canEditBrandKits: boolean;
  publicDomain: string;
}

/**
 * The Appearance page's Brand kit card (ENG-7663): the picker of the Workspace default kit, the kit new
 * surveys in this workspace start with, beside a preview of that kit. Existing surveys keep their kit.
 * Styling is edited on the kit itself, which owners and managers open with "Edit".
 */
export const WorkspaceBrandKitCard = ({
  workspace,
  defaultBrandKit,
  canManage,
  canEditBrandKits,
  publicDomain,
}: Readonly<WorkspaceBrandKitCardProps>) => {
  const { t } = useTranslation();
  const headingId = useId();
  const [previewType, setPreviewType] = useState<TSurveyType>("link");
  const brandKitsQuery = useWorkspaceBrandKits({ workspaceId: workspace.id });
  const setDefault = useSetWorkspaceDefaultBrandKit({ workspaceId: workspace.id });

  const { kits } = getPickerBrandKits({ usable: brandKitsQuery.data, current: defaultBrandKit });
  const savedDefaultId = brandKitsQuery.data?.find((kit) => kit.isWorkspaceDefault)?.id ?? defaultBrandKit.id;
  // Picking only previews a kit (arrow keys select too); the Workspace default changes on Save.
  const [draftKitId, setDraftKitId] = useState<string | null>(null);
  const selected =
    kits.find((kit) => kit.id === (draftKitId ?? savedDefaultId)) ??
    kits.find((kit) => kit.id === savedDefaultId) ??
    defaultBrandKit;
  const hasUnsavedChange = draftKitId !== null && draftKitId !== savedDefaultId;
  // Save asks first: the switch changes what every new survey in the workspace starts with.
  const [confirmOpen, setConfirmOpen] = useState(false);

  const handleSave = () => {
    setConfirmOpen(false);
    if (!hasUnsavedChange) return;
    setDefault.mutate(selected.id, {
      // The draft stays until the refetched list confirms it, so the card never flashes the old default.
      onSuccess: () =>
        toast.success(t("workspace.look.workspace_default_kit_updated", { name: selected.name })),
      onError: (error) =>
        toast.error(getV3ApiErrorMessage(error, t("workspace.look.workspace_default_kit_update_failed"))),
    });
  };

  return (
    <div className="flex flex-col gap-6 lg:flex-row">
      <div className="flex flex-col gap-4 lg:w-1/2">
        <h3 id={headingId} className="sr-only">
          {t("workspace.look.brand_kit")}
        </h3>
        <BrandKitPicker
          aria-labelledby={headingId}
          className="xl:grid-cols-2"
          kits={kits}
          value={selected.id}
          onChange={setDraftKitId}
          disabled={!canManage}
        />
        {canManage && (
          <div>
            <Button
              type="button"
              size="sm"
              onClick={() => setConfirmOpen(true)}
              disabled={!hasUnsavedChange}
              loading={setDefault.isPending}>
              {t("common.save")}
            </Button>
          </div>
        )}
        {brandKitsQuery.isError && (
          <output className="block text-sm text-slate-500">
            {t("workspace.look.brand_kits_could_not_be_loaded")}
          </output>
        )}
        {canEditBrandKits && (
          <div className="min-w-0">
            <Button asChild variant="outline" size="sm" className="max-w-full">
              <Link
                href={brandKitEditorPath(workspace.organizationId, selected.id)}
                title={t("workspace.look.edit_brand_kit", { name: selected.name })}>
                <ExternalLinkIcon />
                <span className="truncate">
                  {t("workspace.look.edit_brand_kit", { name: selected.name })}
                </span>
              </Link>
            </Button>
          </div>
        )}
      </div>
      <AlertDialog
        open={confirmOpen}
        setOpen={setConfirmOpen}
        headerText={t("workspace.look.workspace_default_kit_confirm_title", { name: selected.name })}
        mainText={t("workspace.look.workspace_default_kit_confirm_description", { name: selected.name })}
        confirmBtnLabel={t("workspace.look.workspace_default_kit_confirm")}
        declineBtnLabel={t("common.cancel")}
        onDecline={() => setConfirmOpen(false)}
        onConfirm={handleSave}
      />
      <div className="relative rounded-lg bg-slate-100 pt-4 lg:w-1/2">
        <div className="sticky top-4 mb-4 max-h-[calc(100vh-2rem)]">
          <ThemeStylingPreviewSurvey
            survey={previewSurvey(workspace.name, t)}
            workspace={withBrandKitLook(workspace, selected)}
            previewType={previewType}
            setPreviewType={setPreviewType}
            publicDomain={publicDomain}
          />
        </div>
      </div>
    </div>
  );
};
