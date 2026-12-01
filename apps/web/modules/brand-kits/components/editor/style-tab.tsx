"use client";

import { CodeIcon, ImageIcon, PaintBucketIcon, PaletteIcon, SparklesIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TSurveyStyling, TSurveyType } from "@formbricks/types/surveys/types";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import { COLOR_DEFAULTS, STYLE_DEFAULTS, getSuggestedColors } from "@/lib/styling/constants";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { CustomCssCard } from "@/modules/custom-css/components/custom-css-card";
import { CustomCssPlanNotice } from "@/modules/custom-css/components/custom-css-plan-notice";
import type { TCustomCssDraft } from "@/modules/custom-css/components/lib/draft";
import type { TCustomCssEditMode } from "@/modules/custom-css/components/lib/edit-mode";
import type { TCustomCssValidationState } from "@/modules/custom-css/components/lib/validation";
import { FormStylingSettings } from "@/modules/survey/editor/components/form-styling-settings";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { BackgroundStylingCard } from "@/modules/ui/components/background-styling-card";
import { Button } from "@/modules/ui/components/button";
import { CardStylingSettings } from "@/modules/ui/components/card-styling-settings";
import {
  DarkContrastWarnings,
  StylingAppearanceProvider,
  StylingAppearanceToggle,
} from "@/modules/ui/components/styling-appearance";
import { ColorField, PageFontField } from "@/modules/ui/components/styling-fields";
import {
  type TStylePanelId,
  getBackgroundSummary,
  getCardSummary,
  getCustomCssSummary,
} from "../../lib/editor-panels";
import type { TBrandKitLogoPlacement } from "../../types";
import { KitImagesField, type KitImagesFieldProps } from "./kit-images-field";
import { KitLogoField } from "./kit-logo-field";
import { KitLogoPlacementField } from "./kit-logo-placement-field";
import { StylePanel, Swatch } from "./style-panel";

type TStylingForm = UseFormReturn<TWorkspaceStyling | TSurveyStyling>;

export interface TKitCustomCssEditor {
  draft: TCustomCssDraft;
  setDraft: (draft: TCustomCssDraft) => void;
  validation: TCustomCssValidationState;
  mode: TCustomCssEditMode;
  billingHref: string | null;
  hasSavedCss: boolean;
}

interface StyleTabProps {
  form: UseFormReturn<TWorkspaceStyling>;
  logo: TLogo | null;
  onLogoChange: (logo: TLogo | null) => void;
  logoPlacement: TBrandKitLogoPlacement;
  onLogoPlacementChange: (placement: TBrandKitLogoPlacement) => void;
  customCss: TKitCustomCssEditor;
  appearance: TStylingAppearance;
  onAppearanceChange: (appearance: TStylingAppearance) => void;
  previewType: TSurveyType;
  openPanels: ReadonlySet<TStylePanelId>;
  setPanelOpen: (id: TStylePanelId, open: boolean) => void;
  uploadWorkspaceId: string;
  colors: string[];
  isUnsplashConfigured: boolean;
  isStorageConfigured: boolean;
  /** The favicon and link preview image (ENG-7667). */
  kitImages: KitImagesFieldProps;
}

/**
 * The kit editor's Style tab: five folding panels holding every setting of the old Appearance theme.
 * Logo and images, and Colors and text, start open; Card, Background and Custom CSS start folded and show
 * their values. The Light / Dark switch at the top of Colors and text is the preview's sun/moon.
 *
 * Logo and images holds the logo, its placement (ENG-7668), and the favicon and link preview image
 * (ENG-7667, `KitImagesField`). Extension point: ENG-7669 replaces the dark-only contrast warning in Colors
 * and text with one warning
 * for Light and Dark.
 */
export const StyleTab = ({
  form,
  logo,
  onLogoChange,
  logoPlacement,
  onLogoPlacementChange,
  customCss,
  appearance,
  onAppearanceChange,
  previewType,
  openPanels,
  setPanelOpen,
  uploadWorkspaceId,
  colors,
  isUnsplashConfigured,
  isStorageConfigured,
  kitImages,
}: Readonly<StyleTabProps>) => {
  const { t } = useTranslation();
  const [confirmSuggestColorsOpen, setConfirmSuggestColorsOpen] = useState(false);
  const stylingForm = form as unknown as TStylingForm;
  const styling = form.watch();
  const card = getCardSummary(styling);
  const background = getBackgroundSummary(styling);
  const cssAppearances = getCustomCssSummary(customCss.draft);
  const panel = (id: TStylePanelId) => ({
    open: openPanels.has(id),
    onOpenChange: (open: boolean) => setPanelOpen(id, open),
  });

  const handleSuggestColors = () => {
    const brandColor = form.getValues().brandColor?.light ?? STYLE_DEFAULTS.brandColor?.light;
    for (const [key, value] of Object.entries(getSuggestedColors(brandColor))) {
      form.setValue(key as keyof TWorkspaceStyling, value, { shouldDirty: true });
      // The dark palette derives from the new light colors, so stale dark overrides are cleared.
      if (key.endsWith(".light")) {
        form.setValue(key.replace(/\.light$/, ".dark") as keyof TWorkspaceStyling, null, {
          shouldDirty: true,
        });
      }
    }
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

  return (
    <>
      <StylePanel
        title={t("workspace.settings.brand_kits.editor.logo_and_images")}
        icon={ImageIcon}
        {...panel("logoAndImages")}>
        <KitLogoField
          logo={logo}
          onChange={onLogoChange}
          uploadWorkspaceId={uploadWorkspaceId}
          isStorageConfigured={isStorageConfigured}
        />
        <KitLogoPlacementField value={logoPlacement} onChange={onLogoPlacementChange} />
        <KitImagesField {...kitImages} />
      </StylePanel>

      <StylePanel
        title={t("workspace.settings.brand_kits.editor.colors_and_text")}
        icon={PaletteIcon}
        {...panel("colorsAndText")}>
        <StylingAppearanceToggle appearance={appearance} onChange={onAppearanceChange} />
        <StylingAppearanceProvider appearance={appearance}>
          <div className="grid grid-cols-2 items-end gap-4">
            <ColorField
              form={stylingForm}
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
          {/* ENG-7669: one contrast warning for Light and Dark replaces this dark-only one. */}
          <DarkContrastWarnings appearance={appearance} styling={styling} />
          <FormStylingSettings open setOpen={() => {}} isSettingsPage embedded form={stylingForm} />
          <PageFontField
            form={stylingForm}
            description={t("workspace.look.font_workspace_description")}
            fallback={false}
          />
        </StylingAppearanceProvider>
      </StylePanel>

      <StylePanel
        title={t("workspace.settings.brand_kits.editor.card")}
        icon={SquareIcon}
        summary={
          <>
            {t("workspace.settings.brand_kits.editor.roundness_summary", { value: card.roundness })}
            {card.colors.map((color, index) => (
              <Swatch key={`${color}-${String(index)}`} color={color} />
            ))}
          </>
        }
        {...panel("card")}>
        <StylingAppearanceProvider appearance={appearance}>
          <CardStylingSettings
            open
            setOpen={() => {}}
            isSettingsPage
            embedded
            surveyType={previewType}
            form={stylingForm}
          />
        </StylingAppearanceProvider>
      </StylePanel>

      <StylePanel
        title={t("workspace.settings.brand_kits.editor.background")}
        icon={PaintBucketIcon}
        summary={
          background.kind === "color" ? <Swatch color={background.color} /> : backgroundLabel[background.kind]
        }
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
            form={stylingForm}
            isStorageConfigured={isStorageConfigured}
          />
        )}
      </StylePanel>

      <StylePanel
        title={t("workspace.settings.brand_kits.editor.custom_css")}
        icon={CodeIcon}
        summary={
          cssAppearances.length === 0
            ? t("workspace.settings.brand_kits.editor.css_none")
            : cssAppearances
                .map((which) =>
                  which === "light"
                    ? t("workspace.look.appearance_light")
                    : t("workspace.look.appearance_dark")
                )
                .join(", ")
        }
        {...panel("customCss")}>
        <CustomCssCard
          scope="workspace"
          appearance={appearance}
          draft={customCss.draft}
          onDraftChange={customCss.setDraft}
          validation={customCss.validation}
          mode={customCss.mode}
          notice={
            customCss.mode === "clear-only" ? (
              <CustomCssPlanNotice billingHref={customCss.billingHref} hasSavedCss />
            ) : undefined
          }
          lockedContent={
            customCss.mode === "clear-only" && !customCss.hasSavedCss ? (
              <CustomCssPlanNotice billingHref={customCss.billingHref} hasSavedCss={false} />
            ) : undefined
          }
          open
          setOpen={() => {}}
          embedded
          isSettingsPage
        />
      </StylePanel>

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
    </>
  );
};
