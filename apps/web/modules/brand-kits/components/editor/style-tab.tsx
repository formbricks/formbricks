"use client";

import { CodeIcon, ImageIcon, PaintBucketIcon, PaletteIcon, SparklesIcon, SquareIcon } from "lucide-react";
import { type Dispatch, type SetStateAction, useCallback, useEffect, useState } from "react";
import type { UseFormReturn } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TStylingColorKey } from "@formbricks/types/dark-palette";
import type { TSurveyStyling, TSurveyType } from "@formbricks/types/surveys/types";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import { COLOR_DEFAULTS, STYLE_DEFAULTS, getSuggestedColors } from "@/lib/styling/constants";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { CustomCssCard } from "@/modules/custom-css/components/custom-css-card";
import { CustomCssPlanNotice } from "@/modules/custom-css/components/custom-css-plan-notice";
import type { TCustomCssDraft } from "@/modules/custom-css/components/lib/draft";
import type { TCustomCssEditMode } from "@/modules/custom-css/components/lib/edit-mode";
import type { TCustomCssValidationState } from "@/modules/custom-css/components/lib/validation";
import { FormStylingSettings } from "@/modules/survey/editor/components/form-styling-settings";
import type { TBackgroundImageUpload } from "@/modules/survey/editor/components/image-survey-bg";
import { AlertDialog } from "@/modules/ui/components/alert-dialog";
import { BackgroundStylingCard } from "@/modules/ui/components/background-styling-card";
import { Button } from "@/modules/ui/components/button";
import { CardStylingSettings } from "@/modules/ui/components/card-styling-settings";
import {
  StylingAppearanceProvider,
  StylingAppearanceToggle,
} from "@/modules/ui/components/styling-appearance";
import { ColorField, PageFontField } from "@/modules/ui/components/styling-fields";
import { ColorFieldAttentionProvider } from "@/modules/ui/components/styling-fields/color-field-attention";
import { type TKitContrastWarning, getKitContrastWarnings } from "../../lib/contrast";
import {
  type TStylePanelId,
  getBackgroundSummary,
  getCardSummary,
  getContrastFieldPanel,
  getCustomCssSummary,
} from "../../lib/editor-panels";
import type { TBrandKitLogoPlacement } from "../../types";
import { KitContrastWarning, useContrastFieldMessage } from "./kit-contrast-warning";
import { KitImagesField, type KitImagesFieldProps } from "./kit-images-field";
import { KitLogoField } from "./kit-logo-field";
import { KitLogoPlacementField } from "./kit-logo-placement-field";
import { StylePanel, Swatch } from "./style-panel";

type TStylingForm = UseFormReturn<TWorkspaceStyling | TSurveyStyling>;

// Long enough to outlast a drag in the color picker, as the survey's dark contrast warnings wait.
const CONTRAST_SETTLE_MS = 400;
// How long a warning entry's focus request waits for its field to render (a panel opening).
const FOCUS_REQUEST_MS = 1000;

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
  onLogoChange: Dispatch<SetStateAction<TLogo | null>>;
  logoPlacement: TBrandKitLogoPlacement;
  onLogoPlacementChange: (placement: TBrandKitLogoPlacement) => void;
  customCss: TKitCustomCssEditor;
  appearance: TStylingAppearance;
  onAppearanceChange: (appearance: TStylingAppearance) => void;
  previewType: TSurveyType;
  openPanels: ReadonlySet<TStylePanelId>;
  setPanelOpen: (id: TStylePanelId, open: boolean) => void;
  uploadWorkspaceId: string;
  /** Where an uploaded background goes: the kit's own uploads (`brandKitBackgroundUpload`). */
  backgroundUpload: TBackgroundImageUpload;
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
 * (ENG-7667, `KitImagesField`).
 *
 * Colors and text opens with the kit's one contrast warning (ENG-7669) for Light and Dark. An entry
 * switches to its appearance, opens the panel holding its field and focuses it; warned fields keep an
 * amber border with their ratio. A typed color is never changed.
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
  backgroundUpload,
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

  // Debounce a string, not the array: the form hands over a new object on every render. Recomputed on
  // every picker move, an entry crossing its threshold would appear and vanish mid-drag.
  const settled = useDebouncedValue(JSON.stringify(getKitContrastWarnings(styling)), CONTRAST_SETTLE_MS);
  const contrastWarnings: TKitContrastWarning[] = JSON.parse(settled);
  const getFieldMessage = useContrastFieldMessage();
  const fieldMessages: Partial<Record<TStylingColorKey, string>> = Object.fromEntries(
    contrastWarnings
      .filter((warning) => warning.appearance === appearance)
      .map((warning) => [warning.key, getFieldMessage(warning)])
  );

  const [focusKey, setFocusKey] = useState<TStylingColorKey | null>(null);
  const clearFocusKey = useCallback(() => setFocusKey(null), []);
  // A request no field picks up (its field is not shown) must not steal focus later.
  useEffect(() => {
    if (!focusKey) return;
    const timeout = setTimeout(clearFocusKey, FOCUS_REQUEST_MS);
    return () => clearTimeout(timeout);
  }, [focusKey, clearFocusKey]);

  const handleSelectContrastWarning = (warning: TKitContrastWarning) => {
    onAppearanceChange(warning.appearance);
    setPanelOpen(getContrastFieldPanel(warning.key), true);
    setFocusKey(warning.key);
  };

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
    <ColorFieldAttentionProvider messages={fieldMessages} focusKey={focusKey} onFocused={clearFocusKey}>
      <StylePanel
        title={t("workspace.settings.brand_kits.editor.logo_and_images")}
        icon={ImageIcon}
        {...panel("logoAndImages")}>
        <div className="divide-y divide-slate-100 [&>*]:py-5 [&>*:first-child]:pt-1 [&>*:last-child]:pb-0">
          <KitLogoField
            logo={logo}
            onChange={onLogoChange}
            uploadTarget={kitImages.uploadTarget}
            isStorageConfigured={isStorageConfigured}
          />
          <KitLogoPlacementField value={logoPlacement} onChange={onLogoPlacementChange} />
          <KitImagesField {...kitImages} />
        </div>
      </StylePanel>

      <StylePanel
        title={t("workspace.settings.brand_kits.editor.colors_and_text")}
        icon={PaletteIcon}
        summary={
          contrastWarnings.length > 0 ? (
            <span className="truncate font-medium text-amber-700">
              {t("workspace.settings.brand_kits.editor.contrast_issues", {
                count: contrastWarnings.length,
              })}
            </span>
          ) : undefined
        }
        {...panel("colorsAndText")}>
        <KitContrastWarning warnings={contrastWarnings} onSelect={handleSelectContrastWarning} />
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
            imageUpload={backgroundUpload}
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
    </ColorFieldAttentionProvider>
  );
};
