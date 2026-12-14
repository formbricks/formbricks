import { getWorkflowsRouteAuth } from "@/modules/ee/workflows/lib/auth";
import { getWorkflowEmailAuthoringContext } from "@/modules/ee/workflows/lib/email-authoring-context";
import { WorkflowBuilderPage } from "@/modules/ee/workflows/pages/workflow-builder-page";
import { isSurveyVisibilityEnforced } from "@/modules/survey/visibility/lib/gate";

const WorkflowPage = async (
  props: Readonly<{ params: Promise<{ workspaceId: string; workflowId: string }> }>
) => {
  const params = await props.params;
  // Pages render in parallel with the gating layout, so the page runs the gate too: an organization
  // without Workflows gets not found before the server-side context is resolved.
  const { isReadOnly, isOwnerOrManager } = await getWorkflowsRouteAuth(params.workspaceId);

  // Resolve the bound survey + team/sender context server-side so the send_email inspector renders
  // Follow-Ups-parity controls (recall body, recipient options) from fully-formed props.
  const [emailAuthoringContext, surveyVisibilityEnabled] = await Promise.all([
    getWorkflowEmailAuthoringContext({
      workflowId: params.workflowId,
      workspaceId: params.workspaceId,
      isOwnerOrManager,
    }),
    isSurveyVisibilityEnforced(),
  ]);

  return (
    <WorkflowBuilderPage
      workspaceId={params.workspaceId}
      workflowId={params.workflowId}
      isReadOnly={isReadOnly}
      emailAuthoringContext={emailAuthoringContext}
      surveyVisibilityEnabled={surveyVisibilityEnabled}
    />
  );
};

export default WorkflowPage;
