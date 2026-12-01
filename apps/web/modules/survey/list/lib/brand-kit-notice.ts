import type { TFunction } from "i18next";
import type { TSurveyCopyResource } from "@/app/api/internal/surveys/[surveyId]/copies/serializers";

/**
 * Why a copied or duplicated survey has another brand kit than its source (ENG-7664): the source's kit
 * isn't available in the target workspace, so the copy uses that workspace's default kit. `null` when the
 * copy kept its kit.
 */
export const getBrandKitCopyNotice = (copy: TSurveyCopyResource, t: TFunction): string | null => {
  if (!copy.brandKitNotice) return null;
  const { kitName, workspaceName, fallbackKitName } = copy.brandKitNotice;
  return t("workspace.surveys.brand_kit_not_available_in_copy_target", {
    kit: kitName,
    workspace: workspaceName,
    fallbackKit: fallbackKitName,
  });
};
