import { type TSurveyStyling } from "@formbricks/types/surveys/types";
import { type TWorkspaceStyling } from "@formbricks/types/workspace";

/** The styling a survey takes from "Reset to kit styles": a copy of the kit's current values. */
export const getKitResetStyling = (
  kitStyling: Partial<TWorkspaceStyling> | null | undefined
): TSurveyStyling => {
  const { allowStyleOverwrite: _allowStyleOverwrite, ...baseStyling } = kitStyling ?? {};

  return { ...baseStyling, overwriteThemeStyling: true };
};
