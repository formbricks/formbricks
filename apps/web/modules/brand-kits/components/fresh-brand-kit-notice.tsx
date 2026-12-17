"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { TruncationTooltip } from "@/modules/ui/components/info-tooltip";
import { brandKitEditorPath, brandKitsSettingsPath } from "../lib/routes";

interface FreshBrandKitNoticeProps {
  organizationId: string;
  workspaceName: string;
  kit: { id: string; name: string };
  onContinue: () => void;
}

/**
 * What the create-workspace dialog shows after a workspace got a fresh kit because its organization has
 * no Organization default kit (ENG-7666): that a kit was created, that it can be edited, and why — with
 * where to set an Organization default kit. Only owners and managers create workspaces, and they can do
 * both.
 */
export const FreshBrandKitNotice = ({
  organizationId,
  workspaceName,
  kit,
  onContinue,
}: Readonly<FreshBrandKitNoticeProps>) => {
  const { t } = useTranslation();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("workspace.settings.brand_kits.fresh_kit_title", { kit: kit.name })}</DialogTitle>
        <DialogDescription>
          {t("workspace.settings.brand_kits.fresh_kit_description", {
            kit: kit.name,
            workspace: workspaceName,
          })}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-2 text-sm text-slate-600">
        <p>{t("workspace.settings.brand_kits.fresh_kit_reason")}</p>
        <Link
          href={brandKitsSettingsPath(organizationId)}
          className="font-medium text-slate-900 underline underline-offset-2">
          {t("workspace.settings.brand_kits.set_organization_default_kit")}
        </Link>
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" asChild className="min-w-0">
          <Link href={brandKitEditorPath(organizationId, kit.id)}>
            <TruncationTooltip className="truncate">
              {t("workspace.settings.brand_kits.edit_kit", { name: kit.name })}
            </TruncationTooltip>
          </Link>
        </Button>
        <Button onClick={onContinue}>{t("common.continue")}</Button>
      </DialogFooter>
    </>
  );
};
