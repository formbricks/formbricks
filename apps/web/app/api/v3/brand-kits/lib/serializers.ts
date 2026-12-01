import type { TCustomCssInput } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TBrandKit, TBrandKitLogoPlacement } from "@/modules/brand-kits/types";

/** `BrandKitResource` in the v3 spec. The lock is `styling.allowStyleOverwrite`. */
export type TV3BrandKitResource = {
  id: string;
  organizationId: string;
  name: string;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  logoPlacement: TBrandKitLogoPlacement;
  customCss: TCustomCssInput | null;
  faviconUrl: string | null;
  linkPreviewImageUrl: string | null;
  availability: { type: "all" } | { type: "workspaces"; workspaceIds: string[] };
  isOrganizationDefault: boolean;
  defaultForWorkspaces: { id: string; name: string }[];
  surveyCount: number;
  updatedAt: string;
};

export const serializeV3BrandKit = (kit: TBrandKit, organizationId: string): TV3BrandKitResource => ({
  id: kit.id,
  organizationId,
  name: kit.name,
  styling: kit.styling,
  logo: kit.logo,
  logoPlacement: kit.logoPlacement,
  customCss: kit.customCss,
  faviconUrl: kit.faviconUrl,
  linkPreviewImageUrl: kit.linkPreviewImageUrl,
  availability:
    kit.availability === "all"
      ? { type: "all" }
      : { type: "workspaces", workspaceIds: kit.availableWorkspaceIds },
  isOrganizationDefault: kit.isOrganizationDefault,
  defaultForWorkspaces: kit.defaultForWorkspaces,
  surveyCount: kit.surveyCount,
  updatedAt: kit.updatedAt,
});
