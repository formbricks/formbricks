"use client";

import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { EmailLookSwatch } from "@/modules/brand-kits/components/editor/style-panel";
import type { TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import { InspectorCard } from "@/modules/ee/workflows/components/inspector/inspector-card";
import { useWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/components/workflow-email-authoring-context";
import {
  type TSendEmailBrandKitPicker,
  getSendEmailBrandKitEditHref,
} from "@/modules/ee/workflows/lib/email-brand-kit";
import { Badge } from "@/modules/ui/components/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Skeleton } from "@/modules/ui/components/skeleton";

/**
 * One kit as the picker lists it, in the trigger and the options: its email logo (small, as in
 * `BrandKitPicker`), a tiny email in its main email colors (Brand, Card and Canvas background), name,
 * "Default".
 */
const BrandKitOptionLabel = ({ kit }: Readonly<{ kit: TBrandKitOption }>) => {
  const { t } = useTranslation();
  return (
    <span className="flex min-w-0 items-center gap-2">
      {kit.emailLogoUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- user-uploaded logos, any host
        <img src={kit.emailLogoUrl} alt="" className="h-4 w-auto max-w-16 object-contain" />
      )}
      {kit.emailLook && <EmailLookSwatch look={kit.emailLook} />}
      <span className="truncate">{kit.name}</span>
      {kit.isWorkspaceDefault && (
        <Badge type="gray" size="tiny" text={t("common.default")} className="shrink-0" />
      )}
    </span>
  );
};

interface WorkflowEmailBrandKitCardProps {
  /** The workflow's workspace; none until the editor has loaded the workflow. */
  workspaceId: string | undefined;
  /**
   * The workspace's kits with the step's kit picked (`getSendEmailBrandKitPicker`); null while they load or
   * when none is offered. The form picks it once: its body editor paints button links in the same kit.
   */
  picker: TSendEmailBrandKitPicker | null;
  /** Whether the workspace's kits have loaded, and whether loading them failed. */
  brandKitsStatus: { isSuccess: boolean; isError: boolean };
  isEditable: boolean;
  onChange: (brandKitId: string) => void;
}

/**
 * The Send email step's brand kit (ADR 0097, ENG-7915): the kit its email is sent in, picked from the kits
 * usable in the workspace. Shows nothing for a viewer who may use no kit (a reader gets an empty list).
 * Owners and managers also get "Edit email style", to the picked kit's Email tab (the server-resolved
 * `canEditBrandKits` of the authoring context).
 */
export const WorkflowEmailBrandKitCard = ({
  workspaceId,
  picker,
  brandKitsStatus,
  isEditable,
  onChange,
}: Readonly<WorkflowEmailBrandKitCardProps>) => {
  const { t } = useTranslation();
  const labelId = useId();
  const authoringContext = useWorkflowEmailAuthoringContext();
  // Follows the select, also for a step not saved yet on the Workspace default kit.
  const editEmailStyleHref = getSendEmailBrandKitEditHref({
    organizationId: authoringContext?.organizationId ?? null,
    canEditBrandKits: authoringContext?.canEditBrandKits ?? false,
    brandKitId: picker?.selected.id,
  });

  if (!workspaceId || (brandKitsStatus.isSuccess && !picker)) return null;

  const renderBody = () => {
    if (brandKitsStatus.isError) {
      return <p className="text-sm text-slate-500">{t("workspace.look.brand_kits_could_not_be_loaded")}</p>;
    }
    if (!picker) return <Skeleton className="h-10 w-full" />;
    return (
      <Select value={picker.selected.id} onValueChange={onChange} disabled={!isEditable}>
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-w-(--radix-select-trigger-width)">
          {picker.kits.map((kit) => (
            <SelectItem key={kit.id} value={kit.id} title={kit.name} className="[&>span]:min-w-0">
              <BrandKitOptionLabel kit={kit} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };

  return (
    <InspectorCard title={<span id={labelId}>{t("workspace.surveys.edit.brand_kit")}</span>}>
      {renderBody()}
      {/* The kit editor's Email tab, in a new tab, as the survey Styling tab's link (ENG-7918). */}
      {editEmailStyleHref && (
        <Link
          href={editEmailStyleHref}
          target="_blank"
          className="inline-flex w-fit items-center gap-1 text-xs text-slate-500 underline hover:text-slate-700">
          {t("common.edit_email_style")}
          <ExternalLinkIcon className="size-3" aria-hidden="true" />
        </Link>
      )}
    </InspectorCard>
  );
};
