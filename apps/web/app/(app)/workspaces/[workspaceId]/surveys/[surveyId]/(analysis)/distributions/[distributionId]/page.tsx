import { notFound } from "next/navigation";
import { getSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { DistributionPage } from "@/modules/distributions/components/distribution-page";
import { canEditDistributions } from "@/modules/distributions/lib/edit-access";
import { getDistribution } from "@/modules/distributions/lib/service";
import { getSegments } from "@/modules/ee/contacts/segments/lib/segments";
import { getFeatureAccess } from "@/modules/entitlements/lib/feature-access";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";

const Page = async (
  props: Readonly<{ params: Promise<{ workspaceId: string; surveyId: string; distributionId: string }> }>
) => {
  const params = await props.params;
  const { session, organization, isReadOnly, workspace } = await getSurveyAuth(
    params.workspaceId,
    params.surveyId
  );

  const [survey, distribution, contactsAccess, canEdit] = await Promise.all([
    getSurvey(params.surveyId),
    getDistribution(params.surveyId, params.distributionId),
    getFeatureAccess(organization.id, "contacts"),
    canEditDistributions({ userId: session.user.id, surveyId: params.surveyId, isReadOnly }),
  ]);
  const isDistributionReadOnly = !canEdit;
  // Only a link survey has distributions, and only its own.
  if (survey?.type !== "link" || !distribution) {
    return notFound();
  }

  // Inviting a segment needs the Contacts licence and edit access; readers never open the dialog.
  const isContactsEnabled = contactsAccess === "on";
  const segments =
    isContactsEnabled && !isDistributionReadOnly
      ? await getSegments(workspace.id, await getUserVisibleSurveyWhere(session.user.id, organization.id))
      : [];

  return (
    <DistributionPage
      workspaceId={workspace.id}
      surveyId={survey.id}
      distributionId={distribution.id}
      surveyName={survey.name}
      isReadOnly={isDistributionReadOnly}
      isContactsEnabled={isContactsEnabled}
      segments={segments}
    />
  );
};

export default Page;
