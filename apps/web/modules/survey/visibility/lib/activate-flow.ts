import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import { type TSurveyVisibilityUiGate, showVisibilityControls } from "./state";

type TAccess = Readonly<{ canManageVisibility: boolean }>;

/**
 * Activating (or scheduling) a restricted survey first asks who can view it — but only someone who
 * could change the answer. A workspace-visible survey activates exactly as before.
 */
export const shouldAskWhoCanView = ({
  gate,
  access,
  visibility,
}: Readonly<{
  gate: TSurveyVisibilityUiGate;
  access: TAccess | null;
  visibility: TSurveyVisibility;
}>): boolean => showVisibilityControls(gate, access) && visibility === "restricted";
