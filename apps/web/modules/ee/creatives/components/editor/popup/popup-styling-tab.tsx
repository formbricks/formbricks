"use client";

import { LayoutTemplateIcon, PaletteIcon, ScalingIcon, SwatchBookIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { POPUP_CLASS_NAMES, POPUP_ROOT_CLASS, type TPopupStyle } from "@formbricks/creatives";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { BrandKitPicker } from "@/modules/brand-kits/components/brand-kit-picker";
import type { TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import type { TCustomCssValidationState } from "@/modules/custom-css/components/lib/validation";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { NumberStepper } from "@/modules/ui/components/number-stepper";
import { OverlaySettings } from "@/modules/ui/components/overlay-settings";
import { OverridableField } from "@/modules/ui/components/overridable-field";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { StylingAppearanceProvider } from "@/modules/ui/components/styling-appearance";
import { getPopupContrastWarning } from "../../../lib/contrast";
import {
  getPopupColorsSummary,
  getPopupLayoutSummary,
  getPopupShapeSummary,
} from "../../../lib/panel-summaries";
import {
  POPUP_MAX_BORDER_RADIUS,
  POPUP_MAX_PADDING,
  POPUP_MAX_WIDTH,
  POPUP_MIN_WIDTH,
} from "../../../lib/popup-limits";
import type { TSurfaceSection } from "../../../lib/popup-look";
import {
  type TCreativeDevice,
  type TPopupStylingForm,
  offersCloseOnClickOutside,
  withPopupPadding,
  withPopupTheme,
} from "../../../lib/styling-form";
import { AppearanceNote, ColorFields } from "../color-fields";
import { ContrastWarning, useSettledContrastWarning } from "../contrast-warning";
import { CustomCssPanel, type TCreativeCustomCssConfig } from "../custom-css-panel";
import { CustomStylesToggle } from "../custom-styles-toggle";
import { EditorField, EditorPanel } from "../editor-primitives";
import { ColorsSummary } from "../panel-summaries";
import { DeviceSwitch } from "../position-panel";
import { PopupLayoutSummary, PopupShapeSummary } from "./popup-panel-summaries";

const RADIUS_BOUNDS = { min: 0, max: POPUP_MAX_BORDER_RADIUS } as const;
const PADDING_BOUNDS = { min: 0, max: POPUP_MAX_PADDING } as const;

/**
 * The Colors card: the custom colours, and a warning while the Headline or Text the author coloured doesn't
 * read on what it sits on.
 */
const PopupColorsPanel = ({
  styling,
  sections,
  style,
  kitStyle,
  appearance,
  appearanceNote,
  onThemeChange,
}: Readonly<{
  styling: TPopupStylingForm;
  sections: readonly TSurfaceSection[];
  style: TPopupStyle;
  /** The same Pop-up without custom styles: the kit's own colours. */
  kitStyle: TPopupStyle;
  appearance: TStylingAppearance;
  appearanceNote: ReactNode;
  onThemeChange: (patch: Parameters<typeof withPopupTheme>[1]) => void;
}>) => {
  const { t } = useTranslation();
  const kitValue = t("workspace.creatives.popup.brand_kit_value");
  const contrastWarning = useSettledContrastWarning(
    getPopupContrastWarning(style, sections, appearance),
    appearance
  );
  return (
    <EditorPanel
      title={t("workspace.creatives.editor.colors")}
      icon={PaletteIcon}
      fold={{
        id: "colors",
        summary: (
          <ColorsSummary
            summary={getPopupColorsSummary(styling, style, appearance)}
            appearance={appearance}
            contrastRatio={contrastWarning?.ratio ?? null}
            lookAndFeelLabel={kitValue}
          />
        ),
        attention: contrastWarning ? "warning" : undefined,
      }}>
      {appearanceNote}
      <ColorFields
        theme={styling.theme}
        shown={{ light: style.frame.light, dark: style.frame.dark }}
        appearance={appearance}
        inherited={kitStyle.frame.light}
        inheritedLabel={{ value: kitValue, reset: t("workspace.creatives.popup.use_brand_kit_value") }}
        onChange={onThemeChange}
      />
      {contrastWarning && <ContrastWarning warning={contrastWarning} />}
    </EditorPanel>
  );
};

/**
 * A Pop-up's Styling tab (spec 9): its own brand kit, its width and backdrop (Layout), and "Add custom
 * styles" over Colors, Shape & size and Custom CSS, as for a Banner. With custom styles off the Pop-up
 * follows its kit and those cards are hidden; the values set there are kept but not applied. The kit also draws the survey inside;
 * nothing here reaches the questions.
 */
export const PopupStylingTab = ({
  styling,
  sections,
  onChange,
  kits,
  style,
  kitStyle,
  device,
  onDeviceChange,
  appearance,
  customCss,
}: Readonly<{
  styling: TPopupStylingForm;
  /** The Pop-up's Sections, whose colours its texts sit on (the contrast warning). */
  sections: readonly TSurfaceSection[];
  onChange: (styling: TPopupStylingForm) => void;
  /** The workspace's kits, `undefined` while they load. */
  kits: TBrandKitOption[] | undefined;
  /** The computed look: what a field left to the kit, or to desktop, shows. */
  style: TPopupStyle;
  /** The same Pop-up without custom styles. */
  kitStyle: TPopupStyle;
  device: TCreativeDevice;
  onDeviceChange: (device: TCreativeDevice) => void;
  appearance: TStylingAppearance;
  customCss: { config: TCreativeCustomCssConfig; validation: TCustomCssValidationState };
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const { theme } = styling;
  const isOn = theme.customStyles;
  const isPhone = device === "phone";
  const setTheme = (patch: Parameters<typeof withPopupTheme>[1]) => onChange(withPopupTheme(styling, patch));
  const kitValue = t("workspace.creatives.popup.brand_kit_value");
  const useKitValue = t("workspace.creatives.popup.use_brand_kit_value");
  const appearanceNote = <AppearanceNote appearance={appearance} />;

  return (
    <StylingAppearanceProvider appearance={appearance}>
      <EditorPanel
        title={t("workspace.creatives.popup.brand_kit")}
        icon={SwatchBookIcon}
        description={t("workspace.creatives.popup.brand_kit_description")}>
        <span id={`${ids}-kits`} className="sr-only">
          {t("workspace.creatives.popup.brand_kit")}
        </span>
        {kits ? (
          <BrandKitPicker
            kits={kits}
            value={styling.brandKitId ?? ""}
            onChange={(brandKitId) => onChange({ ...styling, brandKitId })}
            aria-labelledby={`${ids}-kits`}
            showDefaultBadge
            className="sm:grid-cols-2 xl:grid-cols-2"
          />
        ) : (
          <Skeleton className="h-32 w-full rounded-xl" />
        )}
      </EditorPanel>

      <EditorPanel
        title={t("workspace.creatives.popup.layout")}
        icon={LayoutTemplateIcon}
        fold={{ id: "layout", summary: <PopupLayoutSummary summary={getPopupLayoutSummary(styling)} /> }}>
        <EditorField label={t("workspace.creatives.popup.popup_width")} htmlFor={`${ids}-width`}>
          <div className="max-w-60">
            <NumberStepper
              id={`${ids}-width`}
              value={styling.width}
              onChange={(width) => onChange({ ...styling, width })}
              min={POPUP_MIN_WIDTH}
              max={POPUP_MAX_WIDTH}
              step={10}
              unit="px"
              aria-describedby={`${ids}-width-hint`}
            />
          </div>
          <p id={`${ids}-width-hint`} className="text-xs text-slate-500">
            {t("workspace.creatives.popup.width_hint")}
          </p>
        </EditorField>
        <OverlaySettings
          overlay={styling.overlay}
          overlayColor={styling.overlayColor}
          overlayOpacity={styling.overlayOpacity}
          onChange={(overlay) => onChange({ ...styling, ...overlay })}
        />
        {offersCloseOnClickOutside(styling) && (
          <AdvancedOptionToggle
            htmlId={`${ids}-click-outside`}
            isChecked={styling.closeOnClickOutside}
            onToggle={(closeOnClickOutside) => onChange({ ...styling, closeOnClickOutside })}
            title={t("workspace.creatives.popup.close_on_click_outside")}
            description={t("workspace.creatives.popup.close_on_click_outside_hint")}
            customContainerClass="border-t border-slate-100 px-0 pt-4 pb-0"
          />
        )}
      </EditorPanel>

      <CustomStylesToggle
        checked={isOn}
        onChange={(customStyles) => setTheme({ customStyles })}
        description={t("workspace.creatives.popup.custom_styles_description")}
      />

      {isOn && (
        <>
          <PopupColorsPanel
            styling={styling}
            sections={sections}
            style={style}
            kitStyle={kitStyle}
            appearance={appearance}
            appearanceNote={appearanceNote}
            onThemeChange={setTheme}
          />

          <EditorPanel
            title={t("workspace.creatives.editor.shape_and_size")}
            icon={ScalingIcon}
            fold={{
              id: "shapeAndSize",
              summary: <PopupShapeSummary summary={getPopupShapeSummary(style, device)} device={device} />,
            }}>
            <fieldset className="min-w-0 space-y-4">
              <div className="max-w-60">
                <OverridableField
                  label={t("workspace.creatives.editor.corner_radius")}
                  htmlFor={`${ids}-radius`}
                  hint={kitValue}
                  resetLabel={useKitValue}
                  onReset={theme.borderRadius !== null ? () => setTheme({ borderRadius: null }) : undefined}>
                  <NumberStepper
                    id={`${ids}-radius`}
                    value={style.frame.borderRadius}
                    onChange={(borderRadius) => setTheme({ borderRadius })}
                    {...RADIUS_BOUNDS}
                    unit="px"
                  />
                </OverridableField>
              </div>
              <div className="space-y-3 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-700">{t("common.size")}</span>
                  <DeviceSwitch device={device} onChange={onDeviceChange} />
                </div>
                <div className="max-w-60">
                  <OverridableField
                    label={t("workspace.creatives.popup.padding")}
                    htmlFor={`${ids}-padding`}
                    hint={isPhone ? t("workspace.creatives.editor.same_as_desktop") : kitValue}
                    resetLabel={isPhone ? t("workspace.creatives.editor.use_desktop_value") : useKitValue}
                    onReset={
                      theme.padding[device] !== null
                        ? () => setTheme(withPopupPadding(theme, device, null))
                        : undefined
                    }>
                    <NumberStepper
                      id={`${ids}-padding`}
                      value={style.frame.padding[device]}
                      onChange={(value) => setTheme(withPopupPadding(theme, device, value))}
                      {...PADDING_BOUNDS}
                      unit="px"
                    />
                  </OverridableField>
                </div>
                <p className="text-xs text-slate-500">{t("workspace.creatives.editor.phone_values_note")}</p>
              </div>
            </fieldset>
          </EditorPanel>

          <CustomCssPanel
            className={POPUP_ROOT_CLASS}
            source={theme.customCss}
            onChange={(source) => setTheme({ customCss: source })}
            validation={customCss.validation}
            config={customCss.config}
            appearanceNote={appearanceNote}
            hint={t("workspace.creatives.popup.custom_css_classes", {
              classes: POPUP_CLASS_NAMES.map((className) => `.${className}`).join(", "),
            })}
          />
        </>
      )}
    </StylingAppearanceProvider>
  );
};
