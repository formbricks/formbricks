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
  brandColor?: string;
};

export const getKitLinkPreview = ({
  images,
  surveyTitle,
  brandColor,
  isRemoveBrandingAllowed,
}: {
  images: TBrandKitImages;
  surveyTitle: string;
  brandColor?: string;
  isRemoveBrandingAllowed: boolean;
}): TKitLinkPreview => ({
  title: surveyTitle,
  faviconUrl: isRemoveBrandingAllowed ? images.faviconUrl : null,
  imageUrl: isRemoveBrandingAllowed ? images.linkPreviewImageUrl : null,
  brandColor,
});

/** Whether a save sets an image the kit did not have, which needs a plan that can remove branding. */
export const needsRemoveBrandingForImages = (
  stored: TBrandKitImages,
  update: Partial<TBrandKitImages>
): boolean =>
  (["faviconUrl", "linkPreviewImageUrl"] as const).some((key) => {
    const next = update[key];
    return next != null && next !== stored[key];
  });
