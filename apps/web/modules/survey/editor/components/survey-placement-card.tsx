"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TPlacement } from "@formbricks/types/common";
import { TSurvey } from "@formbricks/types/surveys/types";
import { useWorkspace } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { Placement } from "@/modules/survey/editor/components/placement";
import {
  type TSurveyPlacement,
  getSurveyPlacement,
  withSurveyPlacement,
} from "@/modules/survey/editor/lib/survey-placement";
import { TOverlaySettingsValue } from "@/modules/ui/components/overlay-settings/lib/utils";

interface SurveyPlacementCardProps {
  readonly localSurvey: TSurvey;
  readonly setLocalSurvey: (survey: TSurvey) => void;
}

/**
 * Where this app survey shows. It starts from the workspace's placement (Bottom right for a new workspace)
 * and every change is the survey's own: there is no workspace-wide placement to edit any more.
 */
export const SurveyPlacementCard = ({ localSurvey, setLocalSurvey }: SurveyPlacementCardProps) => {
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

  return (
    <Collapsible.Root
      open={open}
      onOpenChange={(openState) => {
        if (localSurvey.type !== "link") {
          setOpen(openState);
        }
      }}
      className="w-full rounded-lg border border-slate-300 bg-white">
      <Collapsible.CollapsibleTrigger
        asChild
        className="h-full w-full cursor-pointer rounded-lg hover:bg-slate-50">
        <button type="button" className="inline-flex px-4 py-4 text-left">
          <div className="flex items-center pr-5 pl-2">
            <CheckIcon
              strokeWidth={3}
              className="size-7 rounded-full border border-green-300 bg-green-100 p-1.5 text-green-600"
            />
          </div>
          <div>
            <p className="font-semibold text-slate-800">{t("workspace.surveys.edit.survey_placement")}</p>
            <p className="mt-1 text-sm text-slate-500">
              {t("workspace.surveys.edit.change_the_placement_of_this_survey")}
            </p>
          </div>
        </button>
      </Collapsible.CollapsibleTrigger>
      <Collapsible.CollapsibleContent
        className={`flex ${open && "pb-3"} overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down`}>
        <hr className="py-1 text-slate-600" />
        <div className="w-full p-6">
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
        </div>
      </Collapsible.CollapsibleContent>
    </Collapsible.Root>
  );
};
