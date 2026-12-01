import { organizationSettingsPath } from "@/modules/settings/lib/routes";

/** Organization settings › Brand kits: the organization's kits, for owners and managers. */
export const brandKitsSettingsPath = (organizationId: string): string =>
  organizationSettingsPath(organizationId, "brand-kits");

/**
 * The full-page editor of one kit (owners and managers only), which the cards and the pickers' "Edit" links
 * open. Outside the settings shell, like the survey editor.
 */
export const brandKitEditorPath = (organizationId: string, brandKitId: string): string =>
  `/organizations/${organizationId}/brand-kits/${encodeURIComponent(brandKitId)}`;
