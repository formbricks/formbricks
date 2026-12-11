import { getWorkflowsRouteAuth } from "@/modules/ee/workflows/lib/auth";
import { WorkflowsListPage } from "@/modules/ee/workflows/pages/workflows-list-page";

const WORKFLOWS_PER_PAGE = 12;

const WorkflowsPage = async (props: Readonly<{ params: Promise<{ workspaceId: string }> }>) => {
  const params = await props.params;
  // Pages render in parallel with the gating layout, so the page runs the gate too: an organization
  // without Workflows gets not found before the client list mounts against the 403 API.
  const { isReadOnly } = await getWorkflowsRouteAuth(params.workspaceId);

  return (
    <WorkflowsListPage
      workspaceId={params.workspaceId}
      isReadOnly={isReadOnly}
      workflowsPerPage={WORKFLOWS_PER_PAGE}
    />
  );
};

export default WorkflowsPage;
