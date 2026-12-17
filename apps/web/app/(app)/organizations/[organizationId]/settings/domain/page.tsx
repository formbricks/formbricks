import { notFound } from "next/navigation";
import { AuthenticationError } from "@formbricks/types/errors";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { PrettyUrlsTable } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/domain/components/pretty-urls-table";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import { getTranslate } from "@/lingodotdev/server";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { getSurveysWithSlugsByOrganizationId } from "@/modules/survey/lib/slug";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

const Page = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();

  if (IS_FORMBRICKS_CLOUD) {
    return notFound();
  }

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);

  const { session, organization } = await getOrganizationAuth(params.organizationId);
  if (!session) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  // The favicon moved to each brand kit (ENG-7667): the upgrade copied the organization's into every kit.
  const actorContext = await resolveSurveyActorContext(
    { id: session.user.id, type: "user" },
    organization.id
  );
  const surveys = await getSurveysWithSlugsByOrganizationId(
    organization.id,
    buildVisibleSurveyWhere(actorContext)
  );

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.domain")} />

      <SettingsCard
        title={t("workspace.settings.domain.title")}
        description={t("workspace.settings.domain.description")}
        bodyVariant="flush">
        <PrettyUrlsTable surveys={surveys} />
      </SettingsCard>
    </PageContentWrapper>
  );
};

export default Page;
