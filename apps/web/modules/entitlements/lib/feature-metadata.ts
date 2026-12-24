import "server-only";
import type { Metadata } from "next";
import { getTranslate } from "@/lingodotdev/server";
import { getDashboardsPageAuth } from "@/modules/ee/analysis/lib/dashboards-page-auth";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { hasCreatives } from "@/modules/ee/creatives/lib/access-rules";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { getWorkspaceAuth } from "@/modules/workspaces/lib/utils";
import { type TFeature, getFeatureAccess } from "./feature-access";

// Next resolves metadata independently of a layout's notFound(). Keep the inherited title
// for visible pages that have no title of their own.
const getPageMetadata = async (hidden: boolean, headingKey?: string): Promise<Metadata> => {
  const key = hidden ? "common.page_not_found" : headingKey;
  if (!key) return {};

  const t = await getTranslate();
  return { title: t(key) };
};

export const workspaceFeatureMetadata =
  (feature: TFeature, headingKey?: string) =>
  async ({ params }: Readonly<{ params: Promise<{ workspaceId: string }> }>): Promise<Metadata> => {
    const { workspaceId } = await params;

    // Dashboard Viewers may open dashboards even though getWorkspaceAuth redirects them.
    const organizationId =
      feature === "dashboards"
        ? (await getDashboardsPageAuth(workspaceId)).organizationId
        : (await getWorkspaceAuth(workspaceId)).organization.id;

    if (feature === "creatives") {
      const access = await getCreativesAccess({ organizationId, workspaceId });
      return getPageMetadata(!hasCreatives(access), headingKey);
    }

    const access = await getFeatureAccess(organizationId, feature);
    return getPageMetadata(access === "hidden", headingKey);
  };

export const organizationFeatureMetadata =
  (feature: TFeature) =>
  async ({ params }: Readonly<{ params: Promise<{ organizationId: string }> }>): Promise<Metadata> => {
    const { organizationId } = await params;
    const { organization } = await getOrganizationAuth(organizationId);
    const access = await getFeatureAccess(organization.id, feature);
    return getPageMetadata(access === "hidden");
  };
