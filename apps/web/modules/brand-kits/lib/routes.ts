import { organizationSettingsPath } from "@/modules/settings/lib/routes";

/** Organization settings › Brand kits: the organization's kits, for owners and managers. */
export const brandKitsSettingsPath = (organizationId: string): string =>
  organizationSettingsPath(organizationId, "brand-kits");

/** The editor of one kit, which the pickers' "Edit" links open (owners and managers only). */
export const brandKitEditorPath = (organizationId: string, brandKitId: string): string =>
  `${brandKitsSettingsPath(organizationId)}/${encodeURIComponent(brandKitId)}`;
