import { type TSurveyStyling } from "@formbricks/types/surveys/types";
import { type TWorkspaceStyling } from "@formbricks/types/workspace";

/**
 * The styling a survey keeps once it goes back to its kit ("Reset to kit styles", or custom styling switched
 * off): custom styling off, so the survey renders its kit and follows the kit's later edits (ENG-8127). The
 * kit's current values only seed the form, in case custom styling is switched on again.
 */
export const getKitResetStyling = (
  kitStyling: Partial<TWorkspaceStyling> | null | undefined
): TSurveyStyling => {
  const { allowStyleOverwrite: _allowStyleOverwrite, ...baseStyling } = kitStyling ?? {};

  return { ...baseStyling, overwriteThemeStyling: false };
};
