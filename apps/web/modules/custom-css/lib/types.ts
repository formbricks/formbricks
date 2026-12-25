import type { Workspace } from "@formbricks/database/prisma-browser";
import type { TLogo, TWorkspaceConfig, TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TOrganizationBranding } from "@/modules/ee/whitelabel/remove-branding/lib/organization-branding";

export type TWorkspaceWithConfig = Omit<Workspace, "config"> & { config: TWorkspaceConfig };

/**
 * A workspace row with the theme and logo of its Workspace default kit (ADR-0067), and without any Custom
 * CSS (source, compiled output and the previous revision, up to ~400 KB). The general workspace getters
 * leave the CSS out so it never reaches the browser; Custom CSS is read through
 * `getWorkspaceCustomCssRecord` instead (ENG-2949). Its branding is the organization's.
 */
// Knowledge Graph identity is read through its own authorized settings/context operation. Existing
// presentation objects (including survey authoring) do not gain that unrelated required property.
export type TWorkspaceWithoutCustomCss = Omit<
  TWorkspaceWithConfig,
  "customCss" | "customCssPrevious" | "knowledgeGraphId"
> & {
  styling: TWorkspaceStyling;
  logo: TLogo | null;
} & TOrganizationBranding;
