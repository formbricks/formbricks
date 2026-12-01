import type { TCustomCssInput } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";

/** Longest kit name. The upgrade's and new workspaces' kit names are cut to it too (ENG-7660). */
export const BRAND_KIT_NAME_MAX_LENGTH = 100;

/** How many of a kit's surveys the "still in use" answer names; the count covers the rest. */
export const BRAND_KIT_IN_USE_SURVEYS_LIMIT = 20;

export type TBrandKitAvailability = "all" | "workspaces";
export type TBrandKitLogoPlacement = "topLeft" | "topCenter" | "topRight" | "card";

/** One card of Organization settings › Brand kits. */
export type TBrandKitSummary = {
  id: string;
  name: string;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  faviconUrl: string | null;
  availability: TBrandKitAvailability;
  /** The Organization default kit: new workspaces start with it, and it can't be deleted. */
  isOrganizationDefault: boolean;
  /** The workspaces whose Workspace default kit this is, by name. */
  defaultForWorkspaces: { id: string; name: string }[];
  surveyCount: number;
};

/** A kit as the kit editor edits it. CSS is its editable source, never the compiled output. */
export type TBrandKit = TBrandKitSummary & {
  customCss: TCustomCssInput | null;
  linkPreviewImageUrl: string | null;
  logoPlacement: TBrandKitLogoPlacement;
  updatedAt: string;
};
