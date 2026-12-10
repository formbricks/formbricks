import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TBrandKitLogoPlacement } from "../types";

/**
 * The look a brand kit gives the surveys that use it (ADR-0067): its theme, whose `allowStyleOverwrite`
 * is the kit's "Allow survey-level styling" lock, and its logo. What `resolveSurveyLook` takes as `kit`,
 * besides the stored CSS, which only server code reads.
 */
export type TBrandKitLook = {
  id: string;
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  /** Where link surveys show the logo (ENG-7668). Left out: top left. */
  logoPlacement?: TBrandKitLogoPlacement;
};

/** A kit's theme and logo where workspace-shaped props carry them (`workspace.styling`, `workspace.logo`). */
export type TKitLookFields = {
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  logoPlacement?: TBrandKitLogoPlacement;
};

export type TBrandKitLookWithCss = TBrandKitLook & { customCss: TCustomCssStored | null };

/** A kit's resolved email Brand, Brand text, Card background and Canvas background, as 6-digit hex. */
export type TBrandKitEmailLook = {
  brand: string;
  brandText: string;
  cardBackground: string;
  canvasBackground: string;
};

/**
 * A kit a picker offers (ENG-7663): its name, the look its card and the previews show, and whether it is
 * the workspace's Workspace default kit. Locked when `styling.allowStyleOverwrite` is off.
 */
export type TBrandKitOption = TBrandKitLook & {
  name: string;
  isWorkspaceDefault: boolean;
  /**
   * The logo the kit's emails show, absolute, or null for none (a Send email step's picker, ENG-7915). Set by
   * the workspace's kit list; left out where a picker shows no email logo.
   */
  emailLogoUrl?: string | null;
  /**
   * The kit's main email colors, resolved as its emails are (`getEmailPickerLook`): the same picker draws them
   * as a tiny email, and the step's body editor paints a button link in Brand and Brand text (ENG-7920). Set
   * and left out with `emailLogoUrl`.
   */
  emailLook?: TBrandKitEmailLook;
  /**
   * Whether the survey's follow-ups and verification email use the kit's email style (`isSurveyEmailStyled`);
   * `false` keeps them in Formbricks' look. Set where the survey editor reads its kits; left out elsewhere.
   */
  styleSurveyEmails?: boolean;
};

/** Whether a kit lets its surveys use Survey-level styling ("Allow survey-level styling", ADR-0067). */
export const isBrandKitLocked = (styling: Pick<TWorkspaceStyling, "allowStyleOverwrite">): boolean =>
  styling.allowStyleOverwrite !== true;

/** Prisma select for a kit's look. */
export const brandKitLookSelect = { id: true, styling: true, logo: true, logoPlacement: true } as const;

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
