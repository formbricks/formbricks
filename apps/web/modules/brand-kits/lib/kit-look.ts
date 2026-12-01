import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";

/**
 * The look a brand kit gives the surveys that use it (ADR-0065): its theme, whose `allowStyleOverwrite`
 * is the kit's "Allow survey-level styling" lock, and its logo. What `resolveSurveyLook` takes as `kit`,
 * besides the stored CSS, which only server code reads.
 */
export type TBrandKitLook = {
  id: string;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
};

/** A kit's theme and logo where workspace-shaped props carry them (`workspace.styling`, `workspace.logo`). */
export type TKitLookFields = { styling: TWorkspaceStyling; logo: TLogo | null };

export type TBrandKitLookWithCss = TBrandKitLook & { customCss: TCustomCssStored | null };

/** Prisma select for a kit's look. */
export const brandKitLookSelect = { id: true, styling: true, logo: true } as const;

/** Prisma select for a kit's look and its stored CSS. Server only: the CSS carries the editable source. */
export const brandKitLookWithCssSelect = { ...brandKitLookSelect, customCss: true } as const;

/** Prisma select for a survey's kit look. */
export const surveyBrandKitSelect = { brandKit: { select: brandKitLookSelect } } as const;

/**
 * Prisma select for a workspace's Workspace default kit look. `TWorkspace` keeps `styling` and `logo` at the
 * top level, read from this kit (`withDefaultKitLook`), until the Appearance page becomes a kit picker.
 */
export const workspaceDefaultKitSelect = {
  defaultBrandKitId: true,
  defaultBrandKit: { select: { styling: true, logo: true } },
} as const;

type TWithDefaultKit = { defaultBrandKit: { styling: TWorkspaceStyling; logo: TLogo | null } };

/** Puts the Workspace default kit's theme and logo where `TWorkspace` keeps them. */
export const withDefaultKitLook = <T extends TWithDefaultKit>({
  defaultBrandKit,
  ...workspace
}: T): Omit<T, "defaultBrandKit"> & { styling: TWorkspaceStyling; logo: TLogo | null } => ({
  ...workspace,
  styling: defaultBrandKit.styling,
  logo: defaultBrandKit.logo,
});
