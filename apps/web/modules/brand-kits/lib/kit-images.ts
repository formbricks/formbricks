import { COLOR_DEFAULTS } from "@/lib/styling/constants";

/**
 * A brand kit's favicon and link preview image (ENG-7667). Both follow remove-branding
 * (`getRemoveBrandingPermission`: `hide-branding` on Cloud, the licence self-hosted): link surveys show
 * them only on such a plan, and only such a plan sets a new one. On a plan without it, stored values are
 * kept and ignored at render, and can still be kept or removed.
 */
export type TBrandKitImages = { faviconUrl: string | null; linkPreviewImageUrl: string | null };

/** Largest favicon upload, as the old Organization › Domain favicon had it (100 KB). */
export const BRAND_KIT_FAVICON_MAX_SIZE_MB = 0.1;

/**
 * What a link survey on this kit shows outside the page: the browser tab (favicon and title) and the
 * shared link (image, else the generated card in the brand color). `null` images mean Formbricks' own,
 * as on a plan without remove-branding. The kit editor's preview window bar shows the tab; ENG-7400's
 * link preview shows the rest.
 */
export type TKitLinkPreview = {
  title: string;
  faviconUrl: string | null;
  imageUrl: string | null;
  /** What the link card shows: the kit's image, else the generated card a link gets today. */
  imageSrc: string;
  /** The host of the instance's survey domain, as a chat app shows it under the image. */
  domain: string;
  brandColor?: string;
};

/** The generated card, built like `getSurveyOpenGraphMetadata` builds it for a link without an image. */
const getGeneratedImageSrc = (title: string, brandColor: string | undefined) =>
  `/api/v1/client/og?brandColor=${encodeURIComponent(brandColor ?? COLOR_DEFAULTS.brandColor)}&name=${encodeURIComponent(title)}`;

const getDomain = (publicDomain: string) => {
  try {
    return new URL(publicDomain).host;
  } catch {
    return publicDomain;
  }
};

/** The favicon link surveys show for a kit: a stored one, only on a plan that can remove branding. */
export const getShownKitFavicon = (faviconUrl: string | null, isRemoveBrandingAllowed: boolean) =>
  isRemoveBrandingAllowed ? faviconUrl : null;

export const getKitLinkPreview = ({
  images,
  surveyTitle,
  brandColor,
  isRemoveBrandingAllowed,
  publicDomain,
}: {
  images: TBrandKitImages;
  surveyTitle: string;
  brandColor?: string;
  isRemoveBrandingAllowed: boolean;
  publicDomain: string;
}): TKitLinkPreview => {
  const imageUrl = isRemoveBrandingAllowed ? images.linkPreviewImageUrl : null;
  return {
    title: surveyTitle,
    faviconUrl: getShownKitFavicon(images.faviconUrl, isRemoveBrandingAllowed),
    imageUrl,
    imageSrc: imageUrl ?? getGeneratedImageSrc(surveyTitle, brandColor),
    domain: getDomain(publicDomain),
    brandColor,
  };
};

/** Whether a save sets an image the kit did not have, which needs a plan that can remove branding. */
export const needsRemoveBrandingForImages = (
  stored: TBrandKitImages,
  update: Partial<TBrandKitImages>
): boolean =>
  (["faviconUrl", "linkPreviewImageUrl"] as const).some((key) => {
    const next = update[key];
    return next != null && next !== stored[key];
  });
