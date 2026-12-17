"use client";

import { LayoutTemplateIcon, PaletteIcon, ScalingIcon, SwatchBookIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { POPUP_ROOT_CLASS, type TPopupStyle } from "@formbricks/creatives";
import type { TStylingAppearance } from "@/lib/styling/dark-mode";
import { BrandKitPicker } from "@/modules/brand-kits/components/brand-kit-picker";
import type { TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import type { TCustomCssValidationState } from "@/modules/custom-css/components/lib/validation";
import { NumberStepper } from "@/modules/ui/components/number-stepper";
import { OverlaySettings } from "@/modules/ui/components/overlay-settings";
import { OverridableField } from "@/modules/ui/components/overridable-field";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { StylingAppearanceProvider } from "@/modules/ui/components/styling-appearance";
import { Switch } from "@/modules/ui/components/switch";
import { CUSTOM_STYLE_PANELS } from "../../../lib/editor-panels";
import {
  getPopupColorsSummary,
  getPopupLayoutSummary,
  getPopupShapeSummary,
} from "../../../lib/panel-summaries";
import { POPUP_MAX_WIDTH, POPUP_MIN_WIDTH } from "../../../lib/popup-limits";
import {
  type TCreativeDevice,
  type TPopupStylingForm,
  offersCloseOnClickOutside,
  withPopupPadding,
  withPopupTheme,
} from "../../../lib/styling-form";
import { AppearanceSwitch, ColorFields } from "../color-fields";
import { CustomCssPanel, type TCreativeCustomCssConfig } from "../custom-css-panel";
import { EditorField, EditorPanel, useEditorPanels } from "../editor-primitives";
import { ColorsSummary } from "../panel-summaries";
import { DeviceSwitch } from "../position-panel";
import { PopupLayoutSummary, PopupShapeSummary } from "./popup-panel-summaries";

/** The API's bounds (v3 `PopupTheme`, `CreativePadding`). */
const RADIUS_BOUNDS = { min: 0, max: 100 } as const;
const PADDING_BOUNDS = { min: 0, max: 64 } as const;

/** The classes a Pop-up's own CSS can target (spec 6): a contract once shipped. */
const POPUP_CSS_CLASSES = ["", "-section", "-content", "-image", "-headline", "-text", "-button", "-dismiss"];

/**
 * A Pop-up's Styling tab (spec 9): its own brand kit, its width and backdrop (Layout), and "Add custom
 * styles" over Colors, Shape & size and Custom CSS, as for a Banner. With custom styles off the Pop-up
 * follows its kit; the values set here are kept but not applied. The kit also draws the survey inside;
 * nothing here reaches the questions.
 */
export const PopupStylingTab = ({
  styling,
  onChange,
  kits,
  style,
  kitStyle,
  device,
  onDeviceChange,
  appearance,
  onAppearanceChange,
  customCss,
}: Readonly<{
  styling: TPopupStylingForm;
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
  onAppearanceChange: (appearance: TStylingAppearance) => void;
  customCss: { config: TCreativeCustomCssConfig; validation: TCustomCssValidationState };
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const { setPanelsOpen } = useEditorPanels();
  const { theme } = styling;
  const isOn = theme.customStyles;
  const isPhone = device === "phone";
  const setTheme = (patch: Parameters<typeof withPopupTheme>[1]) => onChange(withPopupTheme(styling, patch));
  const kitValue = t("workspace.creatives.popup.brand_kit_value");
  const useKitValue = t("workspace.creatives.popup.use_brand_kit_value");
  const appearanceSwitch = <AppearanceSwitch appearance={appearance} onChange={onAppearanceChange} />;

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
          <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-4">
            <label htmlFor={`${ids}-click-outside`} className="space-y-0.5">
              <span className="block text-sm font-medium text-slate-900">
                {t("workspace.creatives.popup.close_on_click_outside")}
              </span>
              <span className="block text-xs text-slate-500">
                {t("workspace.creatives.popup.close_on_click_outside_hint")}
              </span>
            </label>
            <Switch
              id={`${ids}-click-outside`}
              checked={styling.closeOnClickOutside}
              onCheckedChange={(closeOnClickOutside) => onChange({ ...styling, closeOnClickOutside })}
            />
          </div>
        )}
      </EditorPanel>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between gap-4">
          <label htmlFor={`${ids}-custom`} className="space-y-0.5">
            <span className="block text-sm font-semibold text-slate-900">
              {t("workspace.creatives.editor.custom_styles")}
            </span>
            <span className="block text-xs text-slate-500">
              {t("workspace.creatives.popup.custom_styles_description")}
            </span>
          </label>
          <Switch
            id={`${ids}-custom`}
            checked={isOn}
            onCheckedChange={(customStyles) => {
              setTheme({ customStyles });
              setPanelsOpen(customStyles ? ["colors"] : CUSTOM_STYLE_PANELS, customStyles);
            }}
          />
        </div>
      </section>

      <EditorPanel
        title={t("workspace.creatives.editor.colors")}
        icon={PaletteIcon}
        fold={{
          id: "colors",
          summary: (
            <ColorsSummary
              summary={getPopupColorsSummary(styling, style, appearance)}
              appearance={appearance}
              contrastRatio={null}
              lookAndFeelLabel={kitValue}
            />
          ),
        }}>
        {appearanceSwitch}
        <ColorFields
          theme={theme}
          shown={{ light: style.frame.light, dark: style.frame.dark }}
          appearance={appearance}
          isOn={isOn}
          inheritedLabel={{ value: kitValue, reset: useKitValue }}
          onChange={setTheme}
        />
      </EditorPanel>

      <EditorPanel
        title={t("workspace.creatives.editor.shape_and_size")}
        icon={ScalingIcon}
        fold={{
          id: "shapeAndSize",
          summary: (
            <PopupShapeSummary summary={getPopupShapeSummary(styling, style, device)} device={device} />
          ),
        }}>
        <fieldset disabled={!isOn} className="min-w-0 space-y-4 disabled:opacity-60">
          <div className="max-w-60">
            <OverridableField
              label={t("workspace.creatives.editor.corner_radius")}
              htmlFor={`${ids}-radius`}
              hint={kitValue}
              resetLabel={useKitValue}
              onReset={
                isOn && theme.borderRadius !== null ? () => setTheme({ borderRadius: null }) : undefined
              }>
              <NumberStepper
                id={`${ids}-radius`}
                value={isOn ? style.frame.borderRadius : kitStyle.frame.borderRadius}
                onChange={(borderRadius) => setTheme({ borderRadius })}
                {...RADIUS_BOUNDS}
                unit="px"
                disabled={!isOn}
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
                  isOn && theme.padding[device] !== null
                    ? () => setTheme(withPopupPadding(theme, device, null))
                    : undefined
                }>
                <NumberStepper
                  id={`${ids}-padding`}
                  value={(isOn ? style : kitStyle).frame.padding[device]}
                  onChange={(value) => setTheme(withPopupPadding(theme, device, value))}
                  {...PADDING_BOUNDS}
                  unit="px"
                  disabled={!isOn}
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
        disabled={!isOn}
        appearanceSwitch={appearanceSwitch}
        hint={t("workspace.creatives.popup.custom_css_classes", {
          classes: POPUP_CSS_CLASSES.map((suffix) => `.${POPUP_ROOT_CLASS}${suffix}`).join(", "),
        })}
      />
    </StylingAppearanceProvider>
  );
};
