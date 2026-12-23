"use client";

import { MoveIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TPlacement } from "@formbricks/types/common";
import { TSurvey } from "@formbricks/types/surveys/types";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { Placement } from "@/modules/survey/editor/components/placement";
import { getPlacementSummary } from "@/modules/survey/editor/lib/settings-cards";
import {
  type TSurveyPlacement,
  getSurveyPlacement,
  withSurveyPlacement,
} from "@/modules/survey/editor/lib/survey-placement";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { TOverlaySettingsValue } from "@/modules/ui/components/overlay-settings/lib/utils";

interface SurveyPlacementCardProps {
  readonly localSurvey: TSurvey;
  readonly setLocalSurvey: (survey: TSurvey) => void;
  /** A Pop-up holds the survey: it draws it in its own layout, so this placement doesn't apply there. */
  readonly isShownByPopup?: boolean;
}

/**
 * Where this app survey shows. It starts from the workspace's placement (Bottom right for a new workspace)
 * and every change is the survey's own: there is no workspace-wide placement to edit any more.
 */
export const SurveyPlacementCard = ({
  localSurvey,
  setLocalSurvey,
  isShownByPopup = false,
}: SurveyPlacementCardProps) => {
  const { workspace } = useWorkspace();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const current = getSurveyPlacement(localSurvey.workspaceOverwrites, workspace);

  const update = (change: Partial<TSurveyPlacement>) => {
    setLocalSurvey({
      ...localSurvey,
      workspaceOverwrites: withSurveyPlacement(localSurvey.workspaceOverwrites, { ...current, ...change }),
    });
  };

  const placementLabels: Record<TPlacement, string> = {
    bottomRight: t("common.bottom_right"),
    topRight: t("common.top_right"),
    topLeft: t("common.top_left"),
    bottomLeft: t("common.bottom_left"),
    center: t("common.centered_modal"),
  };
  const getSummary = () => {
    const summary = getPlacementSummary(localSurvey.workspaceOverwrites, current);
    if (summary.kind === "workspaceDefault")
      return t("workspace.surveys.edit.card_summary.workspace_default");
    const overlayLabel = {
      none: null,
      light: t("common.light_overlay"),
      dark: t("common.dark_overlay"),
    }[summary.overlay];
    return [placementLabels[summary.placement], overlayLabel].filter(Boolean).join(" · ");
  };

  return (
    <EditorPanel
      title={t("workspace.surveys.edit.survey_placement")}
      icon={MoveIcon}
      open={open}
      onOpenChange={setOpen}
      summary={getSummary()}
      description={t("workspace.surveys.edit.change_the_placement_of_this_survey")}>
      {isShownByPopup && (
        <Alert variant="info" alertRole="status">
          <AlertDescription>{t("workspace.creatives.survey_side.placement_shown_by_popup")}</AlertDescription>
        </Alert>
      )}
      <div className="flex w-full items-center rounded-lg border bg-slate-50 p-4">
        <div className="w-full items-center">
          <Placement
            currentPlacement={current.placement}
            setCurrentPlacement={(placement: TPlacement) => update({ placement })}
            setOverlay={(overlay: TOverlaySettingsValue) => update(overlay)}
            overlay={current.overlay}
            overlayColor={current.overlayColor}
            overlayOpacity={current.overlayOpacity}
            setClickOutsideClose={(clickOutsideClose: boolean) => update({ clickOutsideClose })}
            clickOutsideClose={current.clickOutsideClose}
          />
        </div>
      </div>
    </EditorPanel>
  );
};
