import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TLogo } from "@formbricks/types/styling";

/**
 * How a survey looks (ENG-7659): the one place that decides it, for every surface that shows a survey
 * (link page and its metadata, PIN check, SDK environment state, editor and theme previews, embed email).
 *
 * Today's rule: the workspace's Look & Feel, unless the workspace allows survey-level styling ("Allow
 * survey-level styling") and the survey turned its own on ("Use custom styling for this survey"). The
 * survey's own Custom CSS follows the same rule; the workspace CSS applies either way. Brand kits plug in
 * here, so each of their rules is written once.
 *
 * Pure and client-safe: the editor previews call it too.
 */

type TWorkspaceLookStyling = { allowStyleOverwrite?: boolean | null; logo?: TLogo | null };
type TSurveyLookStyling = { overwriteThemeStyling?: boolean | null; logo?: TLogo | null };

export interface TSurveyLookInput<W extends TWorkspaceLookStyling, S extends TSurveyLookStyling> {
  workspace: {
    styling: W;
    logo?: TLogo | null;
    /** Stored workspace Custom CSS. Server only: it carries the editable source. */
    customCss?: TCustomCssStored | null;
  };
  survey: {
    styling?: S | null;
    /** Stored survey Custom CSS. Server only: it carries the editable source. */
    customCss?: TCustomCssStored | null;
    metadata?: { ogImage?: string | null } | null;
  };
  organizationWhitelabel?: { faviconUrl?: string | null } | null;
}

export interface TSurveyLook<W, S> {
  /** The styling the survey renders with: the workspace's or the survey's own, never a mix. */
  styling: W | S;
  /** Whether the survey's own styling (and its Custom CSS) applies. */
  isSurveyStylingApplied: boolean;
  /** The logo shown with the survey: one set in the applied styling, else the workspace logo. */
  logo: TLogo | null;
  /** The Custom CSS that applies, still stored (source included); compile before sending it anywhere. */
  customCss: { workspace: TCustomCssStored | null; survey: TCustomCssStored | null };
  faviconUrl: string | null;
  /** The survey's link preview (Open Graph) image. */
  linkPreviewImage: string | null;
}

/** The rule itself, for callers that hold only the two flags. */
export const isSurveyStylingApplied = (
  workspaceStyling: Pick<TWorkspaceLookStyling, "allowStyleOverwrite"> | null | undefined,
  surveyStyling: Pick<TSurveyLookStyling, "overwriteThemeStyling"> | null | undefined
): boolean => Boolean(workspaceStyling?.allowStyleOverwrite && surveyStyling?.overwriteThemeStyling);

export const resolveSurveyLook = <W extends TWorkspaceLookStyling, S extends TSurveyLookStyling>({
  workspace,
  survey,
  organizationWhitelabel,
}: TSurveyLookInput<W, S>): TSurveyLook<W, S> => {
  const surveyStyling = survey.styling;
  const isApplied = isSurveyStylingApplied(workspace.styling, surveyStyling);
  const styling: W | S = isApplied && surveyStyling ? surveyStyling : workspace.styling;

  return {
    styling,
    isSurveyStylingApplied: isApplied,
    logo: styling.logo?.url ? styling.logo : (workspace.logo ?? null),
    customCss: {
      workspace: workspace.customCss ?? null,
      survey: isApplied ? (survey.customCss ?? null) : null,
    },
    faviconUrl: organizationWhitelabel?.faviconUrl ?? null,
    linkPreviewImage: survey.metadata?.ogImage ?? null,
  };
};
