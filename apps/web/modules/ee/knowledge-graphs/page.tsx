import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { ENTERPRISE_LICENSE_REQUEST_FORM_URL, IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { UpgradePrompt } from "@/modules/ui/components/upgrade-prompt";
import { KnowledgeGraphList } from "./components/graph-list";
import { getKnowledgeGraphWorkspaces } from "./lib/workspace-assignments";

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
  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("knowledge_graphs.title")} />
      {!enabled && (
        <UpgradePrompt
          title={t("knowledge_graphs.upgrade_title")}
          description={t("knowledge_graphs.not_enabled")}
          feature="topic-labeling"
          buttons={[
            {
              text: IS_FORMBRICKS_CLOUD ? t("common.upgrade_plan") : t("common.request_trial_license"),
              href: IS_FORMBRICKS_CLOUD
                ? getOrganizationBillingPath(organization.id, true)
                : ENTERPRISE_LICENSE_REQUEST_FORM_URL,
            },
            {
              text: t("common.learn_more"),
              href: IS_FORMBRICKS_CLOUD
                ? getOrganizationBillingPath(organization.id, true)
                : "https://formbricks.com/learn-more-self-hosting-license?utm_source=formbricks-app&utm_medium=webapp&utm_campaign=ee_lock_knowledge_graphs",
            },
          ]}
        />
      )}
      {enabled && !canManage && (
        <p className="text-sm text-slate-500">{t("common.you_are_not_authorized_to_perform_this_action")}</p>
      )}
      {enabled && canManage && (
        <ApiQueryClientProvider>
          <KnowledgeGraphList
            organizationId={organization.id}
            workspaces={await getKnowledgeGraphWorkspaces(organization.id)}
          />
        </ApiQueryClientProvider>
      )}
    </PageContentWrapper>
  );
};
