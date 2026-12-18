"use client";

import { type TFunction } from "i18next";
import type { Dispatch, SetStateAction } from "react";
import type { UseFormReturn } from "react-hook-form";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TSurvey, TSurveyStyling, TSurveyType } from "@formbricks/types/surveys/types";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { CustomCssCard } from "@/modules/custom-css/components/custom-css-card";
import { CustomCssPlanNotice } from "@/modules/custom-css/components/custom-css-plan-notice";
import {
  type TCustomCssDraft,
  getCustomCssSource,
  toCustomCssDraft,
} from "@/modules/custom-css/components/lib/draft";
import type { TCustomCssEditMode } from "@/modules/custom-css/components/lib/edit-mode";
import type { TCustomCssValidationState } from "@/modules/custom-css/components/lib/validation";
import { SurveyCustomCssCard } from "@/modules/custom-css/components/survey-custom-css-card";
import type { TSurveyCustomCssEditorConfig } from "@/modules/custom-css/components/types";
import type { TBackgroundImageUpload } from "@/modules/survey/editor/components/image-survey-bg";
import { uploadBrandKitImage } from "../../lib/api-client";
import { type TStylePanelId, getCustomCssSummary } from "../../lib/editor-panels";
import type { TBrandKitLogoPlacement } from "../../types";
import { KitImagesField, type KitImagesFieldProps } from "./kit-images-field";
import { KitLogoField } from "./kit-logo-field";
import { KitLogoPlacementField } from "./kit-logo-placement-field";
import { SurveyLogoField } from "./survey-logo-field";

// The props of the styling panels and the panel bodies that differ between the kit and the survey editor.

export interface TKitCustomCssEditor {
  draft: TCustomCssDraft;
  setDraft: (draft: TCustomCssDraft) => void;
  validation: TCustomCssValidationState;
  mode: TCustomCssEditMode;
  hasSavedCss: boolean;
}

/** The survey's Custom CSS: its own layer, edited in the working copy of the survey, on top of the kit's. */
export interface TSurveyCustomCssEditor {
  config: TSurveyCustomCssEditorConfig;
  localSurvey: TSurvey;
  setLocalSurvey: Dispatch<SetStateAction<TSurvey>>;
  savedCustomCss: TCustomCssStored | null;
  validation: TCustomCssValidationState;
  /** Where the inherited brand kit CSS is edited. */
  appearanceHref: string;
}

interface TStylingPanelsBaseProps {
  appearance: TStylingAppearance;
  /** Without it there is no Light / Dark switch: a link survey only renders light. */
  onAppearanceChange?: (appearance: TStylingAppearance) => void;
  /** Which survey type the card arrangement edits; in the survey editor also which panels apply. */
  surveyType: TSurveyType;
  openPanels: ReadonlySet<TStylePanelId>;
  setPanelOpen: (id: TStylePanelId, open: boolean) => void;
  /** The workspace uploads and Unsplash picks go to. */
  uploadWorkspaceId: string;
  colors: string[];
  isUnsplashConfigured: boolean;
  isStorageConfigured: boolean;
}

interface TKitModeProps extends TStylingPanelsBaseProps {
  mode: "kit";
  form: UseFormReturn<TWorkspaceStyling>;
  logo: TLogo | null;
  onLogoChange: Dispatch<SetStateAction<TLogo | null>>;
  logoPlacement: TBrandKitLogoPlacement;
  onLogoPlacementChange: (placement: TBrandKitLogoPlacement) => void;
  customCss: TKitCustomCssEditor;
  /** Where an uploaded background goes: the kit's own uploads (`brandKitBackgroundUpload`). */
  backgroundUpload: TBackgroundImageUpload;
  /** The favicon and link preview image (ENG-7667). */
  kitImages: KitImagesFieldProps;
}

interface TSurveyModeProps extends TStylingPanelsBaseProps {
  mode: "survey";
  form: UseFormReturn<TSurveyStyling>;
  /** The survey's brand kit, whose values the panels start from ("From <kit>" while unchanged). */
  kitName: string;
  kitStyling: Partial<TWorkspaceStyling> | null;
  /** What an app survey renders in while its own styling has no Page font yet: the kit's. */
  pageFontFallback: boolean;
  customCss: TSurveyCustomCssEditor;
}

export type StylingPanelsProps = TKitModeProps | TSurveyModeProps;

/** What a folded Custom CSS says: the appearances with CSS of their own, else whether the kit's applies. */
export const getCssSummary = (
  props: Readonly<StylingPanelsProps>,
  t: TFunction,
  fromKit: string | undefined
) => {
  const draft =
    props.mode === "kit"
      ? props.customCss.draft
      : toCustomCssDraft(getCustomCssSource(props.customCss.localSurvey.customCss));
  const appearances = getCustomCssSummary(draft);
  if (appearances.length > 0)
    return appearances
      .map((which) =>
        which === "light" ? t("workspace.look.appearance_light") : t("workspace.look.appearance_dark")
      )
      .join(", ");
  const inherited = props.mode === "survey" ? props.customCss.config.workspace.source : null;
  return inherited?.light || inherited?.dark ? fromKit : t("workspace.settings.brand_kits.editor.css_none");
};

/** Logo and images: the kit's logo, placement, favicon and link preview image, or the survey's own logo. */
export const LogoPanelFields = (props: Readonly<StylingPanelsProps>) => {
  if (props.mode === "survey")
    return (
      <SurveyLogoField
        form={props.form}
        workspaceId={props.uploadWorkspaceId}
        isStorageConfigured={props.isStorageConfigured}
      />
    );
  return (
    <>
      <KitLogoField
        logo={props.logo}
        onChange={props.onLogoChange}
        uploadFile={(file) => uploadBrandKitImage(file, props.kitImages.uploadTarget)}
        isStorageConfigured={props.isStorageConfigured}
        onUploadingChange={(isUploading) => props.kitImages.onUploadingChange?.("logo", isUploading)}
      />
      <KitLogoPlacementField value={props.logoPlacement} onChange={props.onLogoPlacementChange} />
      <KitImagesField {...props.kitImages} />
    </>
  );
};

/** Custom CSS: the kit's, or the survey's layer on top of the kit's (shown read-only above it). */
export const CustomCssPanelFields = (props: Readonly<StylingPanelsProps>) => {
  if (props.mode === "survey")
    return <SurveyCustomCssCard {...props.customCss} appearance={props.appearance} />;
  const { customCss } = props;
  return (
    <CustomCssCard
      scope="workspace"
      appearance={props.appearance}
      draft={customCss.draft}
      onDraftChange={customCss.setDraft}
      validation={customCss.validation}
      mode={customCss.mode}
      notice={
        customCss.mode === "clear-only" && customCss.hasSavedCss ? (
          <CustomCssPlanNotice hasSavedCss />
        ) : undefined
      }
      lockedContent={
        customCss.mode === "clear-only" && !customCss.hasSavedCss ? (
          <CustomCssPlanNotice hasSavedCss={false} />
        ) : undefined
      }
      open
      setOpen={() => {}}
      embedded
      isSettingsPage
    />
  );
};
