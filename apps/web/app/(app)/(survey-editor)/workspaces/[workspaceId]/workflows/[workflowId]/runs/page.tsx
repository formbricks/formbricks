import { getWorkflowsRouteAuth } from "@/modules/ee/workflows/lib/auth";
import { WorkflowRunsPage } from "@/modules/ee/workflows/pages/workflow-runs-page";

const WorkflowRuns = async (
  props: Readonly<{ params: Promise<{ workspaceId: string; workflowId: string }> }>
) => {
  const { workspaceId, workflowId } = await props.params;
  // Runs the gate too (pages render in parallel with the layout): not found without Workflows.
  const { isReadOnly } = await getWorkflowsRouteAuth(workspaceId);
  return <WorkflowRunsPage workspaceId={workspaceId} workflowId={workflowId} isReadOnly={isReadOnly} />;
};

export default WorkflowRuns;
