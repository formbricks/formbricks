import type { TSurveyCopyBrandKitNotice } from "@/modules/brand-kits/lib/copied-kit";

/** Why a copy has no custom CSS although its source had some (ENG-2949). */
export type TSurveyCopyCustomCssNotice = "plan_required" | "invalid_css";

/** The source had distributions besides its Survey link; the copy only has a Survey link (ENG-8355). */
export type TSurveyCopyDistributionNotice = "survey_link_only";

/** A survey copied into a workspace, as the survey list and the summary's Duplicate read it. */
export type TSurveyCopyResource = {
  id: string;
  workspaceId: string;
  /** Absent when the copy carries its source's custom CSS, or the source had none. */
  customCssNotice?: TSurveyCopyCustomCssNotice;
  /** Present when the source's brand kit can't be used in the target, so the copy got its default kit. */
  brandKitNotice?: TSurveyCopyBrandKitNotice;
  /** Present when the source had distributions besides its Survey link, which the copy leaves out. */
  distributionNotice?: TSurveyCopyDistributionNotice;
};

export const serializeSurveyCopy = (copy: {
  id: string;
  workspaceId: string;
  customCssNotice?: TSurveyCopyCustomCssNotice;
  brandKitNotice?: TSurveyCopyBrandKitNotice;
  distributionNotice?: TSurveyCopyDistributionNotice;
}): TSurveyCopyResource => ({
  id: copy.id,
  workspaceId: copy.workspaceId,
  ...(copy.customCssNotice ? { customCssNotice: copy.customCssNotice } : {}),
  ...(copy.brandKitNotice
    ? {
        brandKitNotice: {
          kitName: copy.brandKitNotice.kitName,
          workspaceName: copy.brandKitNotice.workspaceName,
          fallbackKitName: copy.brandKitNotice.fallbackKitName,
        },
      }
    : {}),
  ...(copy.distributionNotice ? { distributionNotice: copy.distributionNotice } : {}),
});
