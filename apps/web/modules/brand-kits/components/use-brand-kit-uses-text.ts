"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { type TBrandKitUseCounts, getBrandKitUses } from "../lib/display";

/**
 * "3 surveys, 1 workflow and 2 Pop-ups": what wears a kit, as one phrase in the UI language; `null` when
 * nothing does.
 */
export const formatBrandKitUses = (
  t: TFunction,
  language: string,
  counts: TBrandKitUseCounts
): string | null => {
  const labels = getBrandKitUses(counts).map(({ kind, count }) =>
    t(`workspace.settings.brand_kits.${kind}_count`, { count })
  );
  if (labels.length === 0) return null;
  return new Intl.ListFormat(language, { type: "conjunction" }).format(labels);
};

/** `formatBrandKitUses` in the UI's language. */
export const useBrandKitUsesFormatter = () => {
  const { t, i18n } = useTranslation();
  return (counts: TBrandKitUseCounts): string | null => formatBrandKitUses(t, i18n.language, counts);
};
