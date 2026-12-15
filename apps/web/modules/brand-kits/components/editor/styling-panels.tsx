"use client";

import { type TFunction } from "i18next";
import { CodeIcon, ImageIcon, PaintBucketIcon, PaletteIcon, SparklesIcon, SquareIcon } from "lucide-react";
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useEffect, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TCustomCssStored } from "@formbricks/types/custom-css";
import type { TStylingColorKey } from "@formbricks/types/dark-palette";
import type { TSurvey, TSurveyStyling, TSurveyType } from "@formbricks/types/surveys/types";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import { COLOR_DEFAULTS, STYLE_DEFAULTS, getSuggestedColors } from "@/lib/styling/constants";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { useDebouncedValue } from "@/lib/use-debounced-value";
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
import { FormStylingSettings } from "@/modules/survey/editor/components/form-styling-settings";
import type { TBackgroundImageUpload } from "@/modules/survey/editor/components/image-survey-bg";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { BackgroundStylingCard } from "@/modules/ui/components/background-styling-card";
import { Button } from "@/modules/ui/components/button";
import { CardStylingSettings } from "@/modules/ui/components/card-styling-settings";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import {
  DarkContrastWarnings,
  StylingAppearanceProvider,
  StylingAppearanceToggle,
} from "@/modules/ui/components/styling-appearance";
import { ColorField, PageFontField } from "@/modules/ui/components/styling-fields";
import { ColorFieldAttentionProvider } from "@/modules/ui/components/styling-fields/color-field-attention";
import { uploadBrandKitImage } from "../../lib/api-client";
import {
  type TContrastAdjustment,
  type TKitContrastWarning,
  getContrastAdjustment,
  getContrastFixes,
  getKitContrastWarnings,
} from "../../lib/contrast";
import {
  type TStylePanelId,
  getBackgroundSummary,
  getCardSummary,
  getContrastFieldPanel,
  getCustomCssSummary,
  getInheritedPanels,
} from "../../lib/editor-panels";
import type { TBrandKitLogoPlacement } from "../../types";
import { KitContrastWarning } from "./kit-contrast-warning";
import { KitImagesField, type KitImagesFieldProps } from "./kit-images-field";
import { KitLogoField } from "./kit-logo-field";
import { KitLogoPlacementField } from "./kit-logo-placement-field";
import { Swatch } from "./style-panel";
import { SurveyLogoField } from "./survey-logo-field";
import { CONTRAST_SETTLE_MS, useContrastMessages } from "./use-contrast-messages";

type TStylingForm = UseFormReturn<TWorkspaceStyling | TSurveyStyling>;

// How long a warning entry's focus request waits for its field to render (a panel opening).
const FOCUS_REQUEST_MS = 1000;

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

/**
 * The styling panels shared by the brand kit editor's Style tab and the survey editor's Styling tab with
 * "Use custom styling for this survey" on: Logo and images, Colors and text, Card, Background and Custom
 * CSS. Each editor keeps its own form, saving and preview; `mode` decides what differs.
 *
 * - `kit`: the kit's logo with its placement, favicon and link preview image (ENG-7667, ENG-7668); the
 *   kit's contrast warning for Light and Dark (ENG-7669); the kit's Custom CSS. Folded panels show their
 *   values.
 * - `survey`: Hide logo and a logo for this survey only; Background and the logo only for link surveys,
 *   Page font only for app surveys; the survey's Custom CSS on top of the kit's. A folded panel says
 *   "From <kit>" while every value in it is still the kit's.
 */
export const StylingPanels = (props: Readonly<StylingPanelsProps>) => {
  const {
    appearance,
    onAppearanceChange,
    surveyType,
    openPanels,
    setPanelOpen,
    uploadWorkspaceId,
    colors,
    isUnsplashConfigured,
    isStorageConfigured,
  } = props;
  const { t } = useTranslation();
  const [confirmSuggestColorsOpen, setConfirmSuggestColorsOpen] = useState(false);
  const form = props.form as unknown as TStylingForm;
  const styling = form.watch();
  const card = getCardSummary(styling as TWorkspaceStyling);
  const background = getBackgroundSummary(styling as TWorkspaceStyling);
  const isKit = props.mode === "kit";
  const showLogoAndBackground = isKit || surveyType === "link";
  const panel = (id: TStylePanelId) => ({
    open: openPanels.has(id),
    onOpenChange: (open: boolean) => setPanelOpen(id, open),
  });

  // The kit's contrast warning (ENG-7669); the survey editor keeps its dark contrast warnings instead.
  // Each field's line is for the appearance on show; the warning box lists both.
  const { warnings: contrastWarnings, messages: fieldMessages } = useContrastMessages(
    isKit ? getKitContrastWarnings(styling as TWorkspaceStyling) : [],
    (warning) => warning.appearance === appearance
  );
  // What the warning offers settles with its list, so the button doesn't come and go mid-drag.
  const noAdjustment: TContrastAdjustment = { canAdjust: false, isBrandColorLeft: false };
  const contrastAdjustment = JSON.parse(
    useDebouncedValue(
      JSON.stringify(isKit ? getContrastAdjustment(styling as TWorkspaceStyling) : noAdjustment),
      CONTRAST_SETTLE_MS
    )
  ) as TContrastAdjustment;

  const [focusKey, setFocusKey] = useState<TStylingColorKey | null>(null);
  const clearFocusKey = useCallback(() => setFocusKey(null), []);
  // A request no field picks up (its field is not shown) must not steal focus later.
  useEffect(() => {
    if (!focusKey) return;
    const timeout = setTimeout(clearFocusKey, FOCUS_REQUEST_MS);
    return () => clearTimeout(timeout);
  }, [focusKey, clearFocusKey]);

  const handleSelectContrastWarning = (warning: TKitContrastWarning) => {
    onAppearanceChange?.(warning.appearance);
    setPanelOpen(getContrastFieldPanel(warning.key), true);
    setFocusKey(warning.key);
  };

  const handleAdjustContrast = () => {
    const fixes = getContrastFixes(form.getValues() as TWorkspaceStyling);
    // Nothing changed, nothing to report (the colors may have moved since the button last settled).
    if (fixes.length === 0) return;
    for (const { path, color } of fixes) {
      form.setValue(path as keyof TWorkspaceStyling, color, { shouldDirty: true });
    }
    toast.success(t("workspace.settings.brand_kits.editor.contrast_adjusted"));
  };

  const handleSuggestColors = () => {
    const brandColor =
      form.getValues().brandColor?.light ?? STYLE_DEFAULTS.brandColor?.light ?? COLOR_DEFAULTS.brandColor;
    for (const [key, value] of Object.entries(getSuggestedColors(brandColor))) {
      form.setValue(key as keyof TWorkspaceStyling, value, { shouldDirty: true });
      // The dark palette derives from the new light colors, so stale dark overrides are cleared.
      if (key.endsWith(".light")) {
        form.setValue(key.replace(/\.light$/, ".dark") as keyof TWorkspaceStyling, null, {
          shouldDirty: true,
        });
      }
    }
    // Footer link color auto-adjusts for contrast when unset; clear any override so it follows the
    // freshly suggested palette instead of a stale custom value.
    form.setValue("footerLinkColor", undefined, { shouldDirty: true });
    toast.success(t("workspace.look.suggested_colors_applied_please_save"));
    setConfirmSuggestColorsOpen(false);
  };

  const backgroundLabel: Record<Exclude<typeof background.kind, "color">, string> = {
    none: t("workspace.settings.brand_kits.editor.background_none"),
    image: t("workspace.settings.brand_kits.editor.background_image"),
    upload: t("workspace.settings.brand_kits.editor.background_image"),
    animation: t("workspace.settings.brand_kits.editor.background_animation"),
  };

  // Survey mode: a folded panel says where its values come from while they are all still the kit's.
  const inheritedPanels =
    props.mode === "survey" ? getInheritedPanels(styling, props.kitStyling, STYLE_DEFAULTS) : null;
  const fromKit =
    props.mode === "survey"
      ? t("workspace.surveys.edit.styling_from_kit", { name: props.kitName })
      : undefined;
  const summaryOf = (id: Exclude<TStylePanelId, "customCss">, own: ReactNode): ReactNode =>
    inheritedPanels?.has(id) ? fromKit : own;

  const getColorsSummary = () => {
    if (contrastWarnings.length > 0)
      return (
        <span className="truncate font-medium text-amber-700">
          {t("workspace.settings.brand_kits.editor.contrast_issues", { count: contrastWarnings.length })}
        </span>
      );
    if (inheritedPanels?.has("colorsAndText")) return fromKit;
    // Never empty: the colors a survey is mostly drawn in.
    return (
      <>
        <Swatch color={styling.brandColor?.light ?? COLOR_DEFAULTS.brandColor} />
        <Swatch color={styling.elementHeadlineColor?.light ?? COLOR_DEFAULTS.elementHeadlineColor} />
        <Swatch color={styling.inputBgColor?.light ?? COLOR_DEFAULTS.inputBgColor} />
      </>
    );
  };

  // Never empty: whether there is a logo, and in a survey whether it is hidden or the survey's own.
  const getLogoSummary = (): ReactNode => {
    if (props.mode === "kit")
      return props.logo?.url
        ? t("workspace.settings.brand_kits.editor.summary_logo_set")
        : t("workspace.settings.brand_kits.editor.summary_no_logo");
    if (styling.isLogoHidden) return t("workspace.settings.brand_kits.editor.summary_logo_hidden");
    return summaryOf(
      "logoAndImages",
      styling.logo?.url ? t("workspace.settings.brand_kits.editor.summary_own_logo") : fromKit
    );
  };

  return (
    <ColorFieldAttentionProvider messages={fieldMessages} focusKey={focusKey} onFocused={clearFocusKey}>
      {showLogoAndBackground && (
        <EditorPanel
          title={t("workspace.settings.brand_kits.editor.logo_and_images")}
          icon={ImageIcon}
          summary={getLogoSummary()}
          {...panel("logoAndImages")}>
          <div className="space-y-4">
            <LogoPanelFields {...props} />
          </div>
        </EditorPanel>
      )}

      <EditorPanel
        title={t("workspace.settings.brand_kits.editor.colors_and_text")}
        icon={PaletteIcon}
        summary={getColorsSummary()}
        attention={contrastWarnings.length > 0 ? "warning" : undefined}
        {...panel("colorsAndText")}>
        <KitContrastWarning
          warnings={contrastWarnings}
          onSelect={handleSelectContrastWarning}
          onAdjust={contrastAdjustment.canAdjust ? handleAdjustContrast : undefined}
          isBrandColorLeft={contrastAdjustment.isBrandColorLeft}
        />
        {onAppearanceChange && (
          <StylingAppearanceToggle appearance={appearance} onChange={onAppearanceChange} />
        )}
        <StylingAppearanceProvider appearance={appearance}>
          <div className="grid grid-cols-2 items-end gap-4">
            <ColorField
              form={form}
              name="brandColor.light"
              label={t("workspace.surveys.edit.brand_color")}
              fallbackColor={STYLE_DEFAULTS.brandColor?.light ?? COLOR_DEFAULTS.brandColor}
            />
            <div className={cn("flex flex-col gap-1", appearance === "dark" && "mb-5")}>
              <Button
                type="button"
                variant="secondary"
                className="h-10 justify-center gap-1"
                onClick={() => setConfirmSuggestColorsOpen(true)}>
                <SparklesIcon className="mr-2 size-4" />
                {t("workspace.look.suggest_colors")}
              </Button>
            </div>
          </div>
          {props.mode === "survey" && onAppearanceChange && (
            <DarkContrastWarnings appearance={appearance} styling={styling} />
          )}
          <FormStylingSettings open setOpen={() => {}} isSettingsPage embedded form={form} />
          {props.mode === "kit" && (
            <PageFontField
              form={form}
              description={t("workspace.look.font_workspace_description")}
              fallback={false}
            />
          )}
          {/* Link surveys always use the survey font (ENG-3864). */}
          {props.mode === "survey" && surveyType === "app" && (
            <PageFontField
              form={form}
              description={t("workspace.look.font_survey_description")}
              fallback={props.pageFontFallback}
            />
          )}
        </StylingAppearanceProvider>
      </EditorPanel>

      <EditorPanel
        title={t("workspace.settings.brand_kits.editor.card")}
        icon={SquareIcon}
        summary={summaryOf(
          "card",
          <>
            {t("workspace.settings.brand_kits.editor.roundness_summary", { value: card.roundness })}
            {card.colors.map((color, index) => (
              <Swatch key={`${color}-${String(index)}`} color={color} />
            ))}
          </>
        )}
        {...panel("card")}>
        <StylingAppearanceProvider appearance={appearance}>
          <CardStylingSettings
            open
            setOpen={() => {}}
            isSettingsPage
            embedded
            surveyType={surveyType}
            form={form}
          />
        </StylingAppearanceProvider>
      </EditorPanel>

      {showLogoAndBackground && (
        <EditorPanel
          title={t("workspace.settings.brand_kits.editor.background")}
          icon={PaintBucketIcon}
          summary={summaryOf(
            "background",
            background.kind === "color" ? (
              <Swatch color={background.color} />
            ) : (
              backgroundLabel[background.kind]
            )
          )}
          {...panel("background")}>
          {appearance === "dark" ? (
            // Link surveys always render light, so the background has no dark version.
            <p className="text-sm text-slate-500">{t("workspace.look.background_link_surveys_light")}</p>
          ) : (
            <BackgroundStylingCard
              open
              setOpen={() => {}}
              embedded
              isSettingsPage
              workspaceId={uploadWorkspaceId}
              colors={colors}
              isUnsplashConfigured={isUnsplashConfigured}
              form={form}
              isStorageConfigured={isStorageConfigured}
              imageUpload={props.mode === "kit" ? props.backgroundUpload : undefined}
            />
          )}
        </EditorPanel>
      )}

      <EditorPanel
        title={t("workspace.settings.brand_kits.editor.custom_css")}
        icon={CodeIcon}
        summary={getCssSummary(props, t, fromKit)}
        {...panel("customCss")}>
        <CustomCssPanelFields {...props} />
      </EditorPanel>

      <AlertDialog
        open={confirmSuggestColorsOpen}
        setOpen={setConfirmSuggestColorsOpen}
        headerText={t("workspace.look.generate_theme_header")}
        mainText={t("workspace.look.generate_theme_confirmation")}
        confirmBtnLabel={t("workspace.look.generate_theme_btn")}
        declineBtnLabel={t("common.cancel")}
        onConfirm={handleSuggestColors}
        onDecline={() => setConfirmSuggestColorsOpen(false)}
      />
    </ColorFieldAttentionProvider>
  );
};

/** What a folded Custom CSS says: the appearances with CSS of their own, else whether the kit's applies. */
const getCssSummary = (props: Readonly<StylingPanelsProps>, t: TFunction, fromKit: string | undefined) => {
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
const LogoPanelFields = (props: Readonly<StylingPanelsProps>) => {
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
const CustomCssPanelFields = (props: Readonly<StylingPanelsProps>) => {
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
