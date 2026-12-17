"use client";

import { useTranslation } from "react-i18next";
import type { TPopupLayoutSummary, TPopupShapeSummary } from "../../../lib/panel-summaries";
import type { TCreativeDevice } from "../../../lib/styling-form";
import { ModeIcon, SummaryText } from "../panel-summaries";

/** A Pop-up's folded Layout card: "480 px · Dark overlay". */
export const PopupLayoutSummary = ({ summary }: Readonly<{ summary: TPopupLayoutSummary }>) => {
  const { t } = useTranslation();
  const overlays: Record<TPopupLayoutSummary["overlay"], string> = {
    none: t("common.no_overlay"),
    light: t("common.light_overlay"),
    dark: t("common.dark_overlay"),
    custom: t("common.custom_overlay"),
  };
  return (
    <SummaryText>
      {t("workspace.creatives.popup.summary_layout", {
        width: summary.width,
        overlay: overlays[summary.overlay],
      })}
    </SummaryText>
  );
};

/** A Pop-up's folded Shape & size card: its corners and the device's padding, or "From the brand kit". */
export const PopupShapeSummary = ({
  summary,
  device,
}: Readonly<{ summary: TPopupShapeSummary; device: TCreativeDevice }>) => {
  const { t } = useTranslation();
  if (summary.kind === "lookAndFeel") {
    return <SummaryText>{t("workspace.creatives.popup.brand_kit_value")}</SummaryText>;
  }
  return (
    <>
      <ModeIcon device={device} />
      <SummaryText>
        {t("workspace.creatives.popup.summary_shape", {
          radius: summary.borderRadius,
          padding: summary.padding,
        })}
      </SummaryText>
    </>
  );
};
