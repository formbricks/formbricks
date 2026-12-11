import type { TCustomCssInput } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { serializeBrandKitEmail } from "@/app/api/internal/organizations/[organizationId]/brand-kits/serializers";
import type { TBrandKitEmail } from "@/modules/brand-kits/email-style";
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
  /** The email style (ADR 0099); `null` fields follow the survey style. */
  email: TBrandKitEmail;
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
  email: serializeBrandKitEmail(kit.email),
  availability:
    kit.availability === "all"
      ? { type: "all" }
      : { type: "workspaces", workspaceIds: kit.availableWorkspaceIds },
  isOrganizationDefault: kit.isOrganizationDefault,
  defaultForWorkspaces: kit.defaultForWorkspaces,
  surveyCount: kit.surveyCount,
  updatedAt: kit.updatedAt,
});

/**
 * The kit as a reader who reaches only `workspaceIds` sees it (an MCP grant limited to selected workspaces,
 * ENG-7674): the selected workspaces and the workspaces it is the default of among them, and the surveys of
 * those workspaces that use it (`surveyCount`, counted by the caller). Nothing names a workspace beyond them.
 */
export const narrowV3BrandKitToWorkspaces = (
  kit: TV3BrandKitResource,
  workspaceIds: ReadonlySet<string>,
  surveyCount: number
): TV3BrandKitResource => ({
  ...kit,
  availability:
    kit.availability.type === "all"
      ? kit.availability
      : {
          type: "workspaces",
          workspaceIds: kit.availability.workspaceIds.filter((id) => workspaceIds.has(id)),
        },
  defaultForWorkspaces: kit.defaultForWorkspaces.filter(({ id }) => workspaceIds.has(id)),
  surveyCount,
});
