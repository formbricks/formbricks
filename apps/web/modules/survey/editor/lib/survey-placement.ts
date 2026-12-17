import type { TPlacement } from "@formbricks/types/common";
import { resolveOverlayAppearance } from "@formbricks/types/overlay";
import type { TSurveyWorkspaceOverwrites } from "@formbricks/types/surveys/types";
import type { TWorkspace } from "@formbricks/types/workspace";
import type { TOverlaySettingsValue } from "@/modules/ui/components/overlay-settings/lib/utils";

/** Where an app survey shows and how its overlay behaves: what the survey editor's placement card edits. */
export type TSurveyPlacement = TOverlaySettingsValue & { placement: TPlacement; clickOutsideClose: boolean };

type TWorkspacePlacement = Pick<
  TWorkspace,
  "placement" | "clickOutsideClose" | "overlay" | "overlayColor" | "overlayOpacity"
>;

/** A workspace's placement columns as a new workspace gets them. */
const NEW_WORKSPACE_PLACEMENT: TWorkspacePlacement = {
  placement: "bottomRight",
  clickOutsideClose: true,
  overlay: "none",
};

/**
 * The placement an app survey shows with: its own, field by field, else its workspace's, as the SDK
 * resolves it (`workspaceOverwrites.X ?? workspaceSettings.X`). A survey without its own placement starts
 * from the workspace's, which is Bottom right unless an older workspace set another.
 */
export const getSurveyPlacement = (
  overwrites: TSurveyWorkspaceOverwrites | null | undefined,
  workspace: TWorkspacePlacement | null = NEW_WORKSPACE_PLACEMENT
): TSurveyPlacement => {
  workspace ??= NEW_WORKSPACE_PLACEMENT;
  // The overlay resolves as one unit: a survey's colour and opacity only apply with its own overlay.
  const { overlay, color, opacity } = resolveOverlayAppearance(overwrites, workspace);
  return {
    placement: overwrites?.placement ?? workspace.placement,
    clickOutsideClose: overwrites?.clickOutsideClose ?? workspace.clickOutsideClose,
    overlay,
    overlayColor: color,
    overlayOpacity: opacity,
  };
};

/**
 * The survey's overwrites after a change in the placement card. Every placement field is written, so the
 * survey keeps the placement it was shown with even if its workspace's ever changes; other keys stay.
 */
export const withSurveyPlacement = (
  overwrites: TSurveyWorkspaceOverwrites | null | undefined,
  placement: TSurveyPlacement
): TSurveyWorkspaceOverwrites => ({ ...overwrites, ...placement });
