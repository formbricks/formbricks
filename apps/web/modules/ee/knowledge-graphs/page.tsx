import { notFound } from "next/navigation";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { getTranslate } from "@/lingodotdev/server";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { KnowledgeGraphList } from "./components/graph-list";

export const KnowledgeGraphsPage = async ({
  params,
}: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const { organizationId } = await params;
  await redirectBillingRoleFromRestrictedOrgSettings(organizationId);
  const { organization, session } = await getOrganizationAuth(organizationId);
  const t = await getTranslate();
  const [canManage, enabled] = await Promise.all([
    withAuthorizationSurface("page", () =>
      can({ type: "user", id: session.user.id }, "organization.manage", {
        type: "organization",
        id: organization.id,
      })
    ),
    getIsTopicLabelingEnabled(organization.id),
  ]);
  if (!enabled) notFound();

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("knowledge_graphs.title")} />
      {!canManage && (
        <p className="text-sm text-slate-500">{t("common.you_are_not_authorized_to_perform_this_action")}</p>
      )}
      {canManage && (
        <ApiQueryClientProvider>
          <KnowledgeGraphList organizationId={organization.id} />
        </ApiQueryClientProvider>
      )}
    </PageContentWrapper>
  );
};
