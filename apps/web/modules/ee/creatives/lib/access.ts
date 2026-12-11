import "server-only";
import { cache as reactCache } from "react";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getIsCreativesEnabled } from "@/modules/ee/license-check/lib/utils";
import type { TCreativesAccess } from "./access-rules";

// Keyed on primitives so React's request cache dedupes repeated calls (the layout, the page and the
// survey-side UI in one render) into one licence read.
const resolveCreativesAccess = reactCache(
  async (workspaceId: string, knownOrganizationId: string | undefined): Promise<TCreativesAccess> => {
    const organizationId = knownOrganizationId ?? (await getOrganizationIdFromWorkspaceId(workspaceId));
    return (await getIsCreativesEnabled(organizationId)) ? "full" : "none";
  }
);

/**
 * The one place the Creatives access level of a workspace is decided (ENG-6602); every surface (sidebar,
 * pages, API v3, MCP, survey-side UI) acts on its answer through `hasCreatives` (`access-rules.ts`):
 * `full` when the organization has Creatives (`getIsCreativesEnabled`: the Cloud plan's `creatives` key,
 * or a self-hosted licence that includes them), `none` otherwise, on Cloud and self-hosted alike. A
 * licence that loses Creatives hides them; they come back unchanged when it includes them again.
 *
 * Pass the organization id when it is at hand; otherwise it is looked up from the workspace.
 */
export const getCreativesAccess = (
  target: string | Readonly<{ organizationId: string; workspaceId: string }>
): Promise<TCreativesAccess> =>
  typeof target === "string"
    ? resolveCreativesAccess(target, undefined)
    : resolveCreativesAccess(target.workspaceId, target.organizationId);
