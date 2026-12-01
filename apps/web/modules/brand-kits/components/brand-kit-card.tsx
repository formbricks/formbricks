"use client";

import { MoreVerticalIcon, PencilIcon, StarIcon, TextCursorInputIcon, TrashIcon } from "lucide-react";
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
  onDelete: (kit: TBrandKitSummary) => void;
  onMakeOrganizationDefault: (kit: TBrandKitSummary) => void;
  /** `getRemoveBrandingPermission`: link surveys show the favicon only then, so the card does too. */
  isRemoveBrandingAllowed: boolean;
}

/**
 * One kit: a small survey in the kit's colors with its favicon in the corner, the logo and the name, where
 * it is the default and how many surveys use it. Kits of one company often look alike; the favicon tells
 * them apart.
 */
export const BrandKitCard = ({
  organizationId,
  kit,
  onRename,
  onDelete,
  onMakeOrganizationDefault,
  isRemoveBrandingAllowed,
}: Readonly<BrandKitCardProps>) => {
  const { t } = useTranslation();
  const router = useRouter();
  const swatch = getBrandKitSwatch(kit.styling);
  const defaultFor = getDefaultForLabelParts(kit);
  const editHref = brandKitEditorPath(organizationId, kit.id);
  // The Organization default kit wears a badge; the label names the workspaces it is the default of.
  const defaultLabels = defaultFor.workspaceNames;
  const faviconUrl = getShownKitFavicon(kit.faviconUrl, isRemoveBrandingAllowed);

  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      <Link
        href={editHref}
        className="relative flex h-32 items-center justify-center focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:outline-hidden"
        style={{ backgroundColor: swatch.pageColor }}
        aria-label={t("workspace.settings.brand_kits.edit_kit", { name: kit.name })}>
        {faviconUrl && (
          <Image
            src={faviconUrl}
            alt=""
            width={16}
            height={16}
            className="absolute top-2 right-2 size-4 rounded-sm object-contain"
          />
        )}
        <div
          aria-hidden="true"
          className="flex w-3/5 flex-col gap-2 border p-3"
          style={{
            backgroundColor: swatch.cardColor,
            borderColor: swatch.cardBorderColor,
            borderRadius: swatch.roundness,
          }}>
          <span className="h-2 w-4/5 rounded-full" style={{ backgroundColor: swatch.headlineColor }} />
          <span
            className="h-2 w-3/5 rounded-full opacity-40"
            style={{ backgroundColor: swatch.headlineColor }}
          />
          <span
            className="mt-1 h-4 w-12 self-end"
            style={{
              backgroundColor: swatch.buttonColor,
              borderRadius:
                typeof swatch.roundness === "number" ? Math.min(swatch.roundness, 8) : swatch.roundness,
            }}
          />
        </div>
      </Link>
      <div className="flex items-start gap-3 border-t border-slate-200 p-4">
        {kit.logo?.url ? (
          <Image
            src={kit.logo.url}
            alt=""
            width={40}
            height={40}
            className="size-10 shrink-0 rounded-md border border-slate-200 object-contain p-0.5"
            style={kit.logo.bgColor ? { backgroundColor: kit.logo.bgColor } : undefined}
          />
        ) : (
          <span
            aria-hidden="true"
            className="size-10 shrink-0 rounded-md border border-slate-200"
            style={{ backgroundColor: swatch.buttonColor }}
          />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="truncate text-sm font-semibold text-slate-900">
            <Link href={editHref} className="hover:underline">
              {kit.name}
            </Link>
          </h3>
          {defaultFor.isOrganizationDefault && (
            <Badge text={t("workspace.settings.brand_kits.organization_default")} type="info" size="tiny" />
          )}
          {defaultLabels.length > 0 && (
            <p className="truncate text-xs text-slate-500">
              {t("workspace.settings.brand_kits.default_for", { names: defaultLabels.join(", ") })}
            </p>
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
