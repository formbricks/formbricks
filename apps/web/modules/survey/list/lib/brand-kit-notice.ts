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

type TCopyTarget = Readonly<{
  workspaceName: string;
  /** The kits the caller can use in the workspace, `undefined` while loading. */
  kits: ReadonlyArray<Readonly<{ id: string; name: string; isWorkspaceDefault: boolean }>> | undefined;
}>;

/**
 * Before a copy (ENG-7664, "the copy dialog says when the kit changed"): for each selected workspace where
 * the survey's kit can't be used, which kit the copy will get there — the workspace's default kit, as the
 * copy itself decides (`resolveCopiedBrandKit`). Workspaces still loading, or a survey kit not yet known,
 * say nothing.
 */
export const getCopyTargetBrandKitNotices = (
  {
    sourceKitId,
    targets,
  }: Readonly<{ sourceKitId: string | undefined; targets: ReadonlyArray<TCopyTarget> }>,
  t: TFunction
): string[] => {
  if (!sourceKitId) return [];
  return targets.flatMap(({ workspaceName, kits }) => {
    if (!kits || kits.some((kit) => kit.id === sourceKitId)) return [];
    const fallback = kits.find((kit) => kit.isWorkspaceDefault);
    if (!fallback) return [];
    return [
      t("workspace.surveys.brand_kit_not_available_in_copy_target_preview", {
        workspace: workspaceName,
        fallbackKit: fallback.name,
      }),
    ];
  });
};
