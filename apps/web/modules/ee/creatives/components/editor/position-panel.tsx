"use client";

import { MonitorIcon, MoveIcon, RotateCcwIcon, SmartphoneIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { NumberStepper } from "@/modules/ui/components/number-stepper";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import { getPositionSummary } from "../../lib/panel-summaries";
import {
  type TBannerPlacement,
  type TCreativeDevice,
  type TCreativeStylingForm,
  type TFeedbackButtonPlacement,
  getDevicePlacement,
  toBannerPlacement,
  withDevicePlacement,
  withPosition,
} from "../../lib/styling-form";
import { EditorField, EditorPanel, Segmented } from "./editor-primitives";
import { PositionSummary } from "./panel-summaries";

/** Desktop / Phone, for the fields set per device (Size, Position). */
export const DeviceSwitch = ({
  device,
  onChange,
}: Readonly<{ device: TCreativeDevice; onChange: (device: TCreativeDevice) => void }>) => {
  const { t } = useTranslation();
  return (
    <Segmented
      ariaLabel={t("workspace.creatives.editor.size_and_position_for")}
      value={device}
      onChange={onChange}
      options={[
        { value: "desktop", label: t("workspace.creatives.editor.desktop"), icon: MonitorIcon },
        { value: "phone", label: t("common.phone"), icon: SmartphoneIcon },
      ]}
    />
  );
};

/** Position applies with custom styles on or off: the edge and offset, or a banner's edge and Layout. */
export const PositionPanel = ({
  styling,
  onChange,
  device,
  onDeviceChange,
}: Readonly<{
  styling: TCreativeStylingForm;
  onChange: (styling: TCreativeStylingForm) => void;
  device: TCreativeDevice;
  onDeviceChange: (device: TCreativeDevice) => void;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const hasOwnPhonePlacement = styling.position.phone !== null;
  const followsDesktop = device === "phone" && !hasOwnPhonePlacement;
  const resetLabel = t("workspace.creatives.editor.use_desktop_position");

  return (
    <EditorPanel
      title={t("workspace.creatives.editor.position")}
      icon={MoveIcon}
      description={t("workspace.creatives.editor.position_description")}
      fold={{
        id: "position",
        summary: <PositionSummary summary={getPositionSummary(styling, device)} device={device} />,
      }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-slate-500">
          {followsDesktop && t("workspace.creatives.editor.same_as_desktop")}
        </span>
        <div className="flex items-center gap-1">
          {device === "phone" && hasOwnPhonePlacement && (
            <TooltipRenderer tooltipContent={resetLabel} triggerClass="flex">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 text-slate-500"
                onClick={() => onChange(withPosition(styling, { ...styling.position, phone: null }))}
                aria-label={resetLabel}>
                <RotateCcwIcon className="size-3.5" aria-hidden="true" />
              </Button>
            </TooltipRenderer>
          )}
          <DeviceSwitch device={device} onChange={onDeviceChange} />
        </div>
      </div>

      {styling.type === "feedbackButton" ? (
        <FeedbackButtonPosition
          placement={getDevicePlacement(styling.position, device)}
          onChange={(placement) =>
            onChange({ ...styling, position: withDevicePlacement(styling.position, device, placement) })
          }
          offsetId={`${ids}-offset`}
        />
      ) : (
        <BannerPosition
          placement={getDevicePlacement(styling.position, device)}
          onChange={(placement) =>
            onChange({ ...styling, position: withDevicePlacement(styling.position, device, placement) })
          }
        />
      )}
    </EditorPanel>
  );
};

const FeedbackButtonPosition = ({
  placement,
  onChange,
  offsetId,
}: Readonly<{
  placement: TFeedbackButtonPlacement;
  onChange: (placement: TFeedbackButtonPlacement) => void;
  offsetId: string;
}>) => {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-slate-700">{t("workspace.creatives.editor.edge")}</p>
        <Segmented
          fill
          ariaLabel={t("workspace.creatives.editor.edge")}
          value={placement.edge}
          onChange={(edge) => onChange({ ...placement, edge })}
          options={[
            { value: "left", label: t("workspace.creatives.editor.left") },
            { value: "right", label: t("workspace.creatives.editor.right") },
            { value: "bottom", label: t("workspace.creatives.editor.bottom") },
          ]}
        />
      </div>
      <EditorField
        label={t("workspace.creatives.editor.offset")}
        htmlFor={offsetId}
        hint={
          placement.edge === "bottom"
            ? t("workspace.creatives.editor.from_left")
            : t("workspace.creatives.editor.from_top")
        }>
        <NumberStepper
          id={offsetId}
          value={placement.offset}
          onChange={(offset) => onChange({ ...placement, offset })}
          min={0}
          max={100}
          step={5}
          unit="%"
        />
      </EditorField>
    </div>
  );
};

const BannerPosition = ({
  placement,
  onChange,
}: Readonly<{ placement: TBannerPlacement; onChange: (placement: TBannerPlacement) => void }>) => {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-slate-700">{t("workspace.creatives.editor.edge")}</p>
        <Segmented
          fill
          ariaLabel={t("workspace.creatives.editor.edge")}
          value={placement.placement}
          onChange={(edge) => onChange(toBannerPlacement(edge))}
          options={[
            { value: "top", label: t("workspace.creatives.editor.top") },
            { value: "bottom", label: t("workspace.creatives.editor.bottom") },
          ]}
        />
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-slate-700">{t("workspace.creatives.editor.layout")}</p>
        {placement.placement === "bottom" ? (
          <p className="text-xs text-slate-500">{t("workspace.creatives.editor.layout_bottom_overlay")}</p>
        ) : (
          <Segmented
            fill
            ariaLabel={t("workspace.creatives.editor.layout")}
            value={placement.layout}
            onChange={(layout) => onChange(toBannerPlacement("top", layout))}
            options={[
              { value: "inPage", label: t("workspace.creatives.editor.layout_in_page") },
              { value: "overlay", label: t("workspace.creatives.editor.layout_overlay") },
            ]}
          />
        )}
      </div>
      {placement.placement === "top" && (
        <p className="text-xs text-slate-500 sm:col-span-2">
          {placement.layout === "inPage"
            ? t("workspace.creatives.editor.layout_in_page_description")
            : t("workspace.creatives.editor.layout_overlay_description")}
        </p>
      )}
    </div>
  );
};
