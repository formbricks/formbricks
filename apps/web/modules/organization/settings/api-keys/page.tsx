import Link from "next/link";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { assertCan } from "@/lib/authorization";
import { DEFAULT_LOCALE, IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getUserLocale } from "@/lib/user/service";
import { getTranslate } from "@/lingodotdev/server";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { canGrantOrganizationWriteAccess } from "@/modules/organization/settings/api-keys/lib/organization-access";
import { getWorkspacesByOrganizationId } from "@/modules/organization/settings/api-keys/lib/workspaces";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { requireSettingsPageAccess } from "@/modules/settings/lib/require-settings-page-access";
import { Alert, AlertButton, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { ApiKeyList } from "./components/api-key-list";

export const APIKeysPage = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);

  const { organization, session } = await getOrganizationAuth(params.organizationId);

  // Match the permission checked by POST /api/internal/api-keys.
  await requireSettingsPageAccess(organization.id, () =>
    assertCan({ type: "user", id: session.user.id }, "organization.manage_api_keys", {
      type: "organization",
      id: organization.id,
    })
  );

  // ENG-3075: the organization-access *write* toggle mints a key that can manage the organization's
  // users, teams and workspace-team grants, so it is offered only to someone who clears
  // USER_MANAGEMENT_MINIMUM_ROLE. `POST /api/internal/api-keys` asks the same question — this only keeps the UI
  // from offering what the mutation would refuse.
  const [workspaces, locale, canGrantWriteAccess] = await Promise.all([
    getWorkspacesByOrganizationId(organization.id),
    getUserLocale(session.user.id),
    canGrantOrganizationWriteAccess(session.user.id, organization.id),
  ]);

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.api_keys")} />
      {workspaces.length > 0 && (
        <Alert variant="info" alertRole="status" className="max-w-4xl rounded-xl">
          <AlertTitle>{t("workspace.settings.api_keys.connect_app_banner_title")}</AlertTitle>
          <AlertDescription>
            {t("workspace.settings.api_keys.connect_app_banner_description")}
          </AlertDescription>
          <AlertButton asChild>
            <Link href={`/workspaces/${workspaces[0].id}/settings/workspace/app-connection`}>
              {t("workspace.settings.api_keys.connect_app_banner_link")}
            </Link>
          </AlertButton>
        </Alert>
      )}
      <SettingsCard
        title={t("common.api_keys")}
        description={t("workspace.settings.api_keys.api_keys_description")}
        bodyVariant="flush">
        <ApiKeyList
          organizationId={organization.id}
          locale={locale ?? DEFAULT_LOCALE}
          workspaces={workspaces}
          isFormbricksCloud={IS_FORMBRICKS_CLOUD}
          canGrantOrganizationWriteAccess={canGrantWriteAccess}
        />
      </SettingsCard>
    </PageContentWrapper>
  );
};
