import type { TCustomCssInput } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TBrandKitEmail } from "./email-style";

/** Longest kit name. The upgrade's and new workspaces' kit names are cut to it too (ENG-7660). */
export const BRAND_KIT_NAME_MAX_LENGTH = 100;

/** The kit images' file types (logo, favicon, link preview image): raster only, SVG is never stored. */
export const BRAND_KIT_IMAGE_EXTENSIONS = ["png", "jpeg", "jpg", "webp", "ico"] as const;

/** Longest file name or type a kit image upload names. */
export const BRAND_KIT_UPLOAD_FILE_NAME_MAX_LENGTH = 255;

/** Largest kit image upload, as the workspace-scoped public upload allowed. */
export const BRAND_KIT_IMAGE_MAX_SIZE_MB = 5;

/** Most kits an organization creates (CODING_STANDARDS "Input Limits"): far above any brand portfolio. */
export const BRAND_KIT_ORGANIZATION_LIMIT = 100;

/**
 * Most kits one page of `GET /api/v3/brand-kits` returns. Each kit carries its CSS source (up to 100 KB
 * per appearance), so pages stay small; the list pages with a cursor.
 */
export const BRAND_KIT_LIST_PAGE_MAX = 25;

/** How many of a kit's surveys the "still in use" answer names; the count covers the rest. */
export const BRAND_KIT_IN_USE_SURVEYS_LIMIT = 20;

/** How many of a kit's workflows the "still in use" answer names; the count covers the rest. */
export const BRAND_KIT_IN_USE_WORKFLOWS_LIMIT = 20;

export type TBrandKitAvailability = "all" | "workspaces";

/** Most workspaces one availability save may name. */
export const BRAND_KIT_AVAILABILITY_MAX_WORKSPACES = 500;

/** Where a kit can be picked: every workspace of its organization (later ones too), or the selected ones. */
export type TBrandKitAvailabilityInput = { type: "all" } | { type: "workspaces"; workspaceIds: string[] };

/** One workspace row of the kit editor's Settings tab (ENG-7666). */
export type TBrandKitWorkspaceRow = {
  id: string;
  name: string;
  /** Whether the kit can be picked there, as saved. */
  isAvailable: boolean;
  /** The workspace's Workspace default kit, this kit or another. */
  defaultBrandKit: { id: string; name: string };
  /** How many of the workspace's surveys use this kit. */
  surveyCount: number;
  /** How many of the workspace's workflows use this kit (ADR 0097: draft or live version, not archived). */
  workflowCount: number;
  /** How many of the workspace's Pop-ups use this kit (ADR 0109, archived ones too). */
  popupCount: number;
};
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
  /** Workflows whose draft or live version has a Send email step on the kit; archived ones don't count. */
  workflowCount: number;
  /** Pop-ups that wear the kit (ADR 0109), archived ones too. */
  popupCount: number;
};

/** A kit as the kit editor edits it. CSS is its editable source, never the compiled output. */
export type TBrandKit = TBrandKitSummary & {
  /** The workspaces it is available in while `availability` is `workspaces`; empty for all workspaces. */
  availableWorkspaceIds: string[];
  customCss: TCustomCssInput | null;
  linkPreviewImageUrl: string | null;
  logoPlacement: TBrandKitLogoPlacement;
  /** The email style (ADR 0099), every field named; `null` follows the survey style. */
  email: TBrandKitEmail;
  updatedAt: string;
};
