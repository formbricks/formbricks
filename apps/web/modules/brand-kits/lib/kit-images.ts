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
 * What a link survey on this kit shows outside the page: the browser tab's favicon and the shared link's
 * image. `null` images mean Formbricks' own, as on a plan without remove-branding; with no image the
 * shared `LinkPreview` draws the generated card. The kit editor's preview window bar shows the tab;
 * ENG-7400's link preview shows the rest.
 */
export type TKitLinkPreview = {
  faviconUrl: string | null;
  imageUrl: string | null;
  /** The host of the instance's survey domain, as a chat app shows it under the image. */
  domain: string;
};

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
  isRemoveBrandingAllowed,
  publicDomain,
}: {
  images: TBrandKitImages;
  isRemoveBrandingAllowed: boolean;
  publicDomain: string;
}): TKitLinkPreview => ({
  faviconUrl: getShownKitFavicon(images.faviconUrl, isRemoveBrandingAllowed),
  imageUrl: isRemoveBrandingAllowed ? images.linkPreviewImageUrl : null,
  domain: getDomain(publicDomain),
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
