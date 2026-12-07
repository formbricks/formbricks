import type { TCustomCssInput } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TBrandKit, TBrandKitAvailabilityInput, TBrandKitLogoPlacement } from "../types";
import type { TBrandKitUpdateInput } from "./api-client";
import type { TBrandKitImages } from "./kit-images";
import { getAvailabilityChange } from "./settings";

/** The kit editor's drafts, apart from the custom CSS, whose save step the CSS validation decides. */
export type TBrandKitEditorDrafts = {
  styling: TWorkspaceStyling;
  name: string;
  logo: TLogo | null;
  logoPlacement: TBrandKitLogoPlacement;
  images: TBrandKitImages;
  availability: TBrandKitAvailabilityInput;
};

const isSameLogo = (a: TLogo | null, b: TLogo | null) =>
  (a?.url ?? null) === (b?.url ?? null) && (a?.bgColor ?? null) === (b?.bgColor ?? null);

/**
 * What the editor's Save sends. `baseline` is the kit version the drafts were loaded from (or last saved
 * as), not the latest query data: a kit someone else saved since then must answer `brand_kit_changed`
 * instead of being overwritten by drafts that never saw it. `customCss` is sent only when given.
 */
export const getBrandKitUpdateInput = (
  baseline: TBrandKit,
  drafts: TBrandKitEditorDrafts,
  customCss?: TCustomCssInput | null
): TBrandKitUpdateInput => {
  const { styling, name, logo, logoPlacement, images } = drafts;
  const availability = getAvailabilityChange(baseline, drafts.availability);
  return {
    expectedUpdatedAt: baseline.updatedAt,
    styling,
    ...(name.trim() === baseline.name ? {} : { name }),
    ...(isSameLogo(logo, baseline.logo) ? {} : { logo: logo?.url ? logo : null }),
    ...(logoPlacement === baseline.logoPlacement ? {} : { logoPlacement }),
    ...(images.faviconUrl === baseline.faviconUrl ? {} : { faviconUrl: images.faviconUrl }),
    ...(images.linkPreviewImageUrl === baseline.linkPreviewImageUrl
      ? {}
      : { linkPreviewImageUrl: images.linkPreviewImageUrl }),
    ...(customCss === undefined ? {} : { customCss }),
    ...(availability ? { availability } : {}),
  };
};

/**
 * A draft once its save succeeds: the saved value while the draft is still what was submitted, else the
 * edit made while the save was pending, which the next Save sends.
 */
export const settleDraft = <T>(
  current: T,
  submitted: T,
  saved: T,
  isSame: (a: T, b: T) => boolean = Object.is
): T => (isSame(current, submitted) ? saved : current);

/** Applies one image's change to the current images, so overlapping uploads don't drop each other. */
export const mergeKitImages = (
  current: TBrandKitImages,
  change: Partial<TBrandKitImages>
): TBrandKitImages => ({
  ...current,
  ...change,
});
