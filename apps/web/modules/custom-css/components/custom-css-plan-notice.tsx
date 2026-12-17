"use client";

import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { FeatureUpsellInline } from "@/modules/upsell/components/feature-upsell-context";

interface CustomCssPlanNoticeProps {
  /** Saved CSS stays visible (and clearable) after a downgrade; without any, there is only the upsell. */
  hasSavedCss: boolean;
}

/**
 * Custom CSS without the feature (ENG-2949). The upsell shows only while custom CSS access is "upsell"
 * (read from the nearest `FeatureUpsellProvider`), never for a contract. After a downgrade, the saved
 * CSS keeps applying and stays on screen read-only, so the notice says so and that clearing it works.
 */
export const CustomCssPlanNotice = ({ hasSavedCss }: Readonly<CustomCssPlanNoticeProps>) => {
  const { t } = useTranslation();
  const upsell = (
    <FeatureUpsellInline feature="custom-css" description={t("workspace.custom_css.plan_required_upsell")} />
  );

  if (!hasSavedCss) return upsell;

  return (
    <div className="flex flex-col gap-3">
      <Alert variant="warning" alertRole="status">
        <AlertDescription>{t("workspace.custom_css.saved_css_keeps_applying")}</AlertDescription>
      </Alert>
      {upsell}
    </div>
  );
};
