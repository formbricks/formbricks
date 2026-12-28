"use client";

import type { ComponentProps, Key } from "react";
import type { TPlacement } from "@formbricks/types/common";
import type { TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { resolveOverlayAppearance } from "@formbricks/types/overlay";
import type { TSurveyStyling } from "@formbricks/types/surveys/types";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { isRTLLanguage } from "@/modules/survey/link/lib/utils";
import { SurveyInline } from "@/modules/ui/components/survey";
import { getModalBackground, mirrorPlacementForDir } from "../lib/utils";
import { Modal } from "./modal";
import type { TPreviewMode } from "./preview-frame";

type TSurveyInlineProps = ComponentProps<typeof SurveyInline>;

interface AppSurveyModalProps extends Omit<
  TSurveyInlineProps,
  | "survey"
  | "styling"
  | "languageCode"
  | "appearance"
  | "isPreviewMode"
  | "isBrandingEnabled"
  | "isRedirectDisabled"
  | "pageFont"
  | "isCardBorderVisible"
  | "placement"
  | "mode"
> {
  survey: TJsWorkspaceStateSurvey;
  /** The workspace's widget settings, which the survey's own win over. */
  workspace: {
    placement: TPlacement;
    clickOutsideClose: boolean;
    inAppSurveyBranding: boolean;
    /** The brand kit's styling, for the page font a survey's own styling leaves open. */
    styling: TWorkspaceStyling;
  } & Parameters<typeof resolveOverlayAppearance>[1];
  /** The styling the survey shows with. */
  styling: TSurveyStyling | TWorkspaceStyling;
  languageCode: string;
  appearance: TStylingAppearance;
  mode: TPreviewMode;
  isOpen: boolean;
  /** A new key starts the survey over. */
  surveyKey?: Key;
  /** Draws the survey smaller on a desktop frame, which the editor's narrow preview column needs. */
  isScaledDown?: boolean;
  /** What a click next to the survey does; without it the survey closes and comes back by itself. */
  onClickOutside?: () => void;
}

/** A web/app survey on the preview's mock page, placed and styled as the widget shows it on a site. */
export const AppSurveyModal = ({
  survey,
  workspace,
  styling,
  languageCode,
  appearance,
  mode,
  isOpen,
  surveyKey,
  isScaledDown,
  onClickOutside,
  ...surveyProps
}: Readonly<AppSurveyModalProps>) => {
  const overwrites = survey.workspaceOverwrites;
  const placement = mirrorPlacementForDir(
    overwrites?.placement ?? workspace.placement,
    isRTLLanguage(survey, languageCode) ? "rtl" : "ltr"
  );
  const { overlay, color, opacity } = resolveOverlayAppearance(overwrites, workspace);

  return (
    <Modal
      isOpen={isOpen}
      placement={placement}
      previewMode={mode}
      overlay={overlay}
      overlayColor={color}
      overlayOpacity={opacity}
      clickOutsideClose={overwrites?.clickOutsideClose ?? workspace.clickOutsideClose}
      borderRadius={styling.roundness ?? 8}
      // The mock modal paints its own card color around the survey, so it has to follow the dark palette.
      background={getModalBackground(appearance, styling)}
      isScaledDown={isScaledDown}
      onClickOutside={onClickOutside}>
      <SurveyInline
        {...surveyProps}
        key={surveyKey}
        survey={survey}
        styling={styling}
        languageCode={languageCode}
        appearance={appearance}
        placement={placement}
        isPreviewMode
        isRedirectDisabled
        isBrandingEnabled={workspace.inAppSurveyBranding}
        // Page font (ENG-3864): the app survey takes the font of the page around it, here ours.
        pageFont={(styling.pageFont ?? workspace.styling.pageFont) === true}
        isCardBorderVisible={!styling.highlightBorderColor?.light}
      />
    </Modal>
  );
};
