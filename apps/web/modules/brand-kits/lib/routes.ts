import { organizationSettingsPath } from "@/modules/settings/lib/routes";

/** Organization settings › Brand kits: the organization's kits, for owners and managers. */
export const brandKitsSettingsPath = (organizationId: string): string =>
  organizationSettingsPath(organizationId, "brand-kits");

/** A kit editor tab a link can open: `?tab=email` opens the Email tab (ENG-7914), as the survey editor's
 * "Edit email style" link does (ENG-7918). */
export type TBrandKitEditorLinkTab = "email";

/**
 * The full-page editor of one kit (owners and managers only), which the cards and the pickers' "Edit" links
 * open. Outside the settings shell, like the survey editor. Without `tab`, it opens on its first tab.
 */
export const brandKitEditorPath = (
  organizationId: string,
  brandKitId: string,
  tab?: TBrandKitEditorLinkTab
): string => {
  const path = `/organizations/${organizationId}/brand-kits/${encodeURIComponent(brandKitId)}`;
  return tab ? `${path}?tab=${tab}` : path;
};
