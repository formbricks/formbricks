"use client";

import {
  CopyIcon,
  MoreVerticalIcon,
  PencilIcon,
  StarIcon,
  TextCursorInputIcon,
  TrashIcon,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { getBrandKitSwatch, getDefaultForLabelParts } from "../lib/display";
import { getShownKitFavicon } from "../lib/kit-images";
import { brandKitEditorPath } from "../lib/routes";
import type { TBrandKitSummary } from "../types";

interface BrandKitCardProps {
  organizationId: string;
  kit: TBrandKitSummary;
  onRename: (kit: TBrandKitSummary) => void;
  onDuplicate: (kit: TBrandKitSummary) => void;
  onDelete: (kit: TBrandKitSummary) => void;
  onMakeOrganizationDefault: (kit: TBrandKitSummary) => void;
  /** `getRemoveBrandingPermission`: link surveys show the favicon only then, so the card does too. */
  isRemoveBrandingAllowed: boolean;
}

/**
 * One kit: a small survey in the kit's colors with its favicon in the corner, the name, where
 * it is the default and how many surveys use it. Kits of one company often look alike; the favicon tells
 * them apart.
 */
export const BrandKitCard = ({
  organizationId,
  kit,
  onRename,
  onDuplicate,
  onDelete,
  onMakeOrganizationDefault,
  isRemoveBrandingAllowed,
}: Readonly<BrandKitCardProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const swatch = getBrandKitSwatch(kit.styling);
  const defaultFor = getDefaultForLabelParts(kit);
  const editHref = brandKitEditorPath(organizationId, kit.id);
  // The Organization default kit wears a badge; a second badge names the workspaces it is the default of.
  const defaultLabels = defaultFor.workspaceNames;
  const faviconUrl = getShownKitFavicon(kit.faviconUrl, isRemoveBrandingAllowed);
  // The preview card is small, so a large kit roundness is capped to keep its shape readable.
  const cardRadius = typeof swatch.roundness === "number" ? Math.min(swatch.roundness, 6) : swatch.roundness;

  return (
    <article className="relative flex h-full flex-col rounded-xl border border-slate-200 bg-white shadow-xs">
      <Link
        href={editHref}
        className="relative flex h-28 items-center justify-center rounded-t-xl border-b border-slate-200 bg-slate-50 focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden"
        aria-label={t("workspace.settings.brand_kits.edit_kit", { name: kit.name })}>
        {faviconUrl && (
          <Image
            src={faviconUrl}
            alt=""
            width={20}
            height={20}
            className="absolute top-2.5 left-2.5 size-5 rounded-sm object-contain"
          />
        )}
        <div
          aria-hidden="true"
          className="w-40 border p-2 shadow-xs"
          style={{
            backgroundColor: swatch.cardColor,
            borderColor: swatch.cardBorderColor,
            borderRadius: cardRadius,
          }}>
          <div className="mb-1.5 h-1.5 w-20 rounded-full" style={{ backgroundColor: swatch.headlineColor }} />
          <div
            className="mb-1 h-3 w-full rounded-sm border"
            style={{ borderColor: swatch.cardBorderColor }}
          />
          <div
            className="mb-2 h-3 w-full rounded-sm border"
            style={{ borderColor: swatch.cardBorderColor }}
          />
          <div
            className="ml-auto h-3.5 w-10"
            style={{ backgroundColor: swatch.buttonColor, borderRadius: cardRadius }}
          />
        </div>
      </Link>
      <div className="flex items-start justify-between gap-2 p-4">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-medium text-slate-900">
            <Link href={editHref} className="hover:underline">
              {kit.name}
            </Link>
          </h3>
          {(defaultFor.isOrganizationDefault || defaultLabels.length > 0) && (
            <div className="my-1 flex min-w-0 flex-wrap gap-1">
              {defaultFor.isOrganizationDefault && (
                <Badge
                  type="gray"
                  size="tiny"
                  text={t("workspace.settings.brand_kits.organization_default")}
                />
              )}
              {defaultLabels.length > 0 && (
                // A long list of workspace names is cut to the card's width; the title holds all of them.
                <Badge
                  type="gray"
                  size="tiny"
                  className="block max-w-full truncate"
                  title={defaultLabels.join(", ")}
                  text={t("workspace.settings.brand_kits.default_for", { names: defaultLabels.join(", ") })}
                />
              )}
            </div>
          )}
          <p className="text-xs text-slate-500">
            {t("workspace.settings.brand_kits.survey_count", { count: kit.surveyCount })}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-9 shrink-0"
              aria-label={t("workspace.settings.brand_kits.kit_actions", { name: kit.name })}>
              <MoreVerticalIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem icon={<PencilIcon className="size-4" />} onSelect={() => router.push(editHref)}>
              {t("common.edit")}
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<TextCursorInputIcon className="size-4" />}
              onSelect={() => onRename(kit)}>
              {t("common.rename")}
            </DropdownMenuItem>
            <DropdownMenuItem icon={<CopyIcon className="size-4" />} onSelect={() => onDuplicate(kit)}>
              {t("common.duplicate")}
            </DropdownMenuItem>
            {!kit.isOrganizationDefault && (
              <DropdownMenuItem
                icon={<StarIcon className="size-4" />}
                onSelect={() => onMakeOrganizationDefault(kit)}>
                {t("workspace.settings.brand_kits.make_organization_default")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem icon={<TrashIcon className="size-4" />} onSelect={() => onDelete(kit)}>
              {t("common.delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </article>
  );
};
