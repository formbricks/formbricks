import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLogo } from "@formbricks/types/styling";
import { DEFAULT_LOGO_PLACEMENT } from "@/modules/brand-kits/lib/logo-placement";
import type { TBrandKitLogoPlacement } from "@/modules/brand-kits/types";

/**
 * How a survey looks (ENG-7659): the one place that decides it, for every surface that shows a survey
 * (link page and its metadata, PIN check, SDK environment state, editor and theme previews, embed email).
 *
 * The look comes from the survey's brand kit (ADR-0067): the kit's theme, logo and Custom CSS, unless the
 * kit allows survey-level styling ("Allow survey-level styling") and the survey turned its own on ("Use
 * custom styling for this survey"). A locked kit ignores the survey's styling, logo and CSS without
 * deleting them. The survey's own Custom CSS follows the same rule; the kit's CSS applies either way.
 *
 * Pure and client-safe: the editor previews call it too.
 */

type TKitLookStyling = { allowStyleOverwrite?: boolean | null; logo?: TLogo | null };
type TSurveyLookStyling = { overwriteThemeStyling?: boolean | null; logo?: TLogo | null };

export interface TSurveyLookInput<K extends TKitLookStyling, S extends TSurveyLookStyling> {
  /** The survey's brand kit. */
  kit: {
    styling: K;
    logo?: TLogo | null;
    /** Where link surveys show the logo (ENG-7668). Left out: top left, where it always was. */
    logoPlacement?: TBrandKitLogoPlacement | null;
    /** Stored kit Custom CSS. Server only: it carries the editable source. */
    customCss?: TCustomCssStored | null;
    /** The kit's favicon for link surveys (ENG-7667). */
    faviconUrl?: string | null;
    /** The kit's link preview (Open Graph) image (ENG-7667). */
    linkPreviewImageUrl?: string | null;
  };
  survey: {
    styling?: S | null;
    /** Stored survey Custom CSS. Server only: it carries the editable source. */
    customCss?: TCustomCssStored | null;
    metadata?: { ogImage?: string | null } | null;
  };
  /**
   * Whether the organization's plan can remove branding (`getRemoveBrandingPermission`: `hide-branding`
   * on Cloud, the licence self-hosted). The kit's favicon and link preview image follow it; without it
   * their stored values are kept and ignored. Off unless the caller checked.
   */
  isBrandingRemovable?: boolean;
}

export interface TSurveyLook<K, S> {
  /** The styling the survey renders with: the kit's or the survey's own, never a mix. */
  styling: K | S;
  /** Whether the survey's own styling (and its Custom CSS) applies. */
  isSurveyStylingApplied: boolean;
  /** The logo shown with the survey: one set in the applied styling, else the kit logo. */
  logo: TLogo | null;
  /** Where link surveys show that logo: always the kit's, also for a logo set by the survey's own styling. */
  logoPlacement: TBrandKitLogoPlacement;
  /** The Custom CSS that applies, still stored (source included); compile before sending it anywhere. */
  customCss: { kit: TCustomCssStored | null; survey: TCustomCssStored | null };
  /** The kit's favicon, when the plan can remove branding. */
  faviconUrl: string | null;
  /**
   * The link preview (Open Graph) image: the survey's own (Share › Link settings), else the kit's when the
   * plan can remove branding. `null` means the generated card in the brand color.
   */
  linkPreviewImage: string | null;
}

/** The rule itself, for callers that hold only the two flags. */
export const isSurveyStylingApplied = (
  kitStyling: Pick<TKitLookStyling, "allowStyleOverwrite"> | null | undefined,
  surveyStyling: Pick<TSurveyLookStyling, "overwriteThemeStyling"> | null | undefined
): boolean => Boolean(kitStyling?.allowStyleOverwrite && surveyStyling?.overwriteThemeStyling);

/** The link page and the survey card must agree on whether to reserve space for a logo. */
export const hasVisibleSurveyLogo = (
  styling: { isLogoHidden?: boolean | null; logo?: TLogo | null },
  kitLogo: TLogo | null | undefined
): boolean => !styling.isLogoHidden && (Boolean(styling.logo?.url) || Boolean(kitLogo?.url));

export const resolveSurveyLook = <K extends TKitLookStyling, S extends TSurveyLookStyling>({
  kit,
  survey,
  isBrandingRemovable = false,
}: TSurveyLookInput<K, S>): TSurveyLook<K, S> => {
  const surveyStyling = survey.styling;
  const isApplied = isSurveyStylingApplied(kit.styling, surveyStyling);
  const styling: K | S = isApplied && surveyStyling ? surveyStyling : kit.styling;

  return {
    styling,
    isSurveyStylingApplied: isApplied,
    logo: styling.logo?.url ? styling.logo : (kit.logo ?? null),
    logoPlacement: kit.logoPlacement ?? DEFAULT_LOGO_PLACEMENT,
    customCss: {
      kit: kit.customCss ?? null,
      survey: isApplied ? (survey.customCss ?? null) : null,
    },
    faviconUrl: isBrandingRemovable ? (kit.faviconUrl ?? null) : null,
    linkPreviewImage:
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- Skip empty preview URLs at both survey and kit level.
      survey.metadata?.ogImage || (isBrandingRemovable ? (kit.linkPreviewImageUrl ?? null) : null) || null,
  };
};
