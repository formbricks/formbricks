import { withDefaultKitLook, workspaceDefaultKitSelect } from "@/modules/brand-kits/lib/kit-look";
import {
  organizationBrandingSelect,
  withOrganizationBranding,
} from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";

/**
 * How a workspace row is selected and shaped as `TWorkspace`. Kept apart from the service so a loader that
 * reads the workspace inside a wider query (the workspace layout's, ENG-7993) shapes it the same way.
 */
export const selectWorkspace = {
  id: true,
  createdAt: true,
  updatedAt: true,
  legacyEnvironmentId: true,
  name: true,
  organizationId: true,
  languages: true,
  recontactDays: true,
  config: true,
  placement: true,
  clickOutsideClose: true,
  overlay: true,
  overlayColor: true,
  overlayOpacity: true,
  appSetupCompleted: true,
  customHeadScripts: true,
  ...workspaceDefaultKitSelect,
  ...organizationBrandingSelect,
};

/** A selected row as `TWorkspace`: the default kit's look and the organization's branding in place. */
export const toWorkspace = <
  T extends Parameters<typeof withDefaultKitLook>[0] & Parameters<typeof withOrganizationBranding>[0],
>(
  row: T
) => withOrganizationBranding(withDefaultKitLook(row));
