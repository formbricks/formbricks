import type { ReactNode } from "react";
import { WorkflowEditorFrame } from "@/modules/ee/workflows/components/workflow-editor-frame";
import { WorkflowEditorHeader } from "@/modules/ee/workflows/components/workflow-editor-header";
import { WorkflowEditorProvider } from "@/modules/ee/workflows/components/workflow-editor-provider";
import { WorkflowEditorToolbar } from "@/modules/ee/workflows/components/workflow-editor-toolbar";
import { getWorkflowsRouteAuth } from "@/modules/ee/workflows/lib/auth";
import { workspaceFeatureMetadata } from "@/modules/entitlements/lib/feature-metadata";

export const generateMetadata = workspaceFeatureMetadata("workflows");

const WorkflowDetailLayout = async (
  props: Readonly<{
    params: Promise<{ workspaceId: string; workflowId: string }>;
    children: ReactNode;
  }>
) => {
  const params = await props.params;
  // Not found when the organization does not have Workflows (ADR 0105).
  const { isReadOnly } = await getWorkflowsRouteAuth(params.workspaceId);

  return (
    <WorkflowEditorProvider>
      <WorkflowEditorFrame
        workspaceId={params.workspaceId}
        workflowId={params.workflowId}
        header={
          <WorkflowEditorHeader
            workspaceId={params.workspaceId}
            workflowId={params.workflowId}
            isReadOnly={isReadOnly}
          />
        }
        toolbar={<WorkflowEditorToolbar isReadOnly={isReadOnly} />}>
        {props.children}
      </WorkflowEditorFrame>
    </WorkflowEditorProvider>
  );
};

export default WorkflowDetailLayout;
