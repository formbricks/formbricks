import { notFound } from "next/navigation";
import { SurveyContextWrapper } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/context/survey-context";
import { getSurvey } from "@/lib/survey/service";
import { getUserVisibleSurveyWhere } from "@/lib/survey/visibility/actor-context";
import { redactSurveySegmentForViewer } from "@/modules/ee/contacts/segments/lib/segments";
import { getSurveyAuth } from "@/modules/survey/lib/survey-auth";

interface SurveyLayoutProps {
  params: Promise<{ surveyId: string; workspaceId: string }>;
  children: React.ReactNode;
}

const SurveyLayout = async ({ params, children }: Readonly<SurveyLayoutProps>) => {
  const resolvedParams = await params;

  // The layout hands the survey to a client component, so it needs the same
  // workspace <-> survey check as the pages it wraps: a page throwing does not stop
  // this layout from rendering.
  const { session, organization, workspace } = await getSurveyAuth(
    resolvedParams.workspaceId,
    resolvedParams.surveyId
  );

  const [storedSurvey, visibleSurveyWhere] = await Promise.all([
    getSurvey(resolvedParams.surveyId),
    getUserVisibleSurveyWhere(session.user.id, organization.id),
  ]);

  if (!storedSurvey) {
    return notFound();
  }

  // ENG-7539: the survey's segment reaches the browser, so its filters name only surveys this viewer sees.
  const survey = await redactSurveySegmentForViewer(storedSurvey, {
    workspaceId: workspace.id,
    visibleSurveyWhere,
  });

  return <SurveyContextWrapper survey={survey}>{children}</SurveyContextWrapper>;
};

export default SurveyLayout;
