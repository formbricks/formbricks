import "server-only";
import {
  zKnowledgeGraphGroupPreviewRequest,
  zKnowledgeGraphGroupReassignRequest,
} from "@formbricks/api-v3-schemas";
import {
  problemBadRequest,
  problemConflict,
  problemForbidden,
  successResponse,
} from "@/app/api/v3/lib/response";
import {
  getKnowledgeGraphGroup,
  reassignKnowledgeGraphGroup,
} from "@/modules/ee/knowledge-graphs/lib/assignments";
import {
  type TV3KnowledgeGraphRequest,
  authorizeKnowledgeGraph,
  authorizeKnowledgeGraphAssignmentAdministration,
  runKnowledgeGraphOperation,
} from "./access";

type TGroupRequest = TV3KnowledgeGraphRequest & { organizationId: string; body: unknown };

export const previewV3KnowledgeGraphAssignmentGroup = (params: TGroupRequest): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.assignmentPreview", async () => {
    const administration = await authorizeKnowledgeGraphAssignmentAdministration(
      params,
      params.organizationId
    );
    if (administration instanceof Response) return administration;
    const parsed = zKnowledgeGraphGroupPreviewRequest.safeParse(params.body);
    if (!parsed.success)
      return problemBadRequest(params.requestId, "Choose a workspace or Feedback Dataset", {
        instance: params.instance,
      });
    const group = await getKnowledgeGraphGroup(params.organizationId, parsed.data.target);
    if (!group.knowledgeGraphId)
      return problemConflict(
        params.requestId,
        "The group's context is not available; reload its current configuration",
        params.instance
      );
    const source = await authorizeKnowledgeGraph(params, group.knowledgeGraphId, "manage");
    if (source instanceof Response) return source;
    return successResponse(group, { requestId: params.requestId });
  });

export const reassignV3KnowledgeGraphAssignmentGroup = (params: TGroupRequest): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.assignmentReassign", async () => {
    const administration = await authorizeKnowledgeGraphAssignmentAdministration(
      params,
      params.organizationId
    );
    if (administration instanceof Response) return administration;
    const parsed = zKnowledgeGraphGroupReassignRequest.safeParse(params.body);
    if (!parsed.success)
      return problemBadRequest(params.requestId, "Invalid Knowledge Graph group reassignment", {
        instance: params.instance,
      });
    const group = await getKnowledgeGraphGroup(params.organizationId, parsed.data.target);
    if (!group.knowledgeGraphId)
      return problemConflict(
        params.requestId,
        "The group's context is not available; reload its current configuration",
        params.instance
      );
    const source = await authorizeKnowledgeGraph(params, group.knowledgeGraphId, "manage");
    if (source instanceof Response) return source;
    const destination = await authorizeKnowledgeGraph(params, parsed.data.knowledgeGraphId, "manage");
    if (destination instanceof Response || destination.organizationId !== params.organizationId)
      return problemForbidden(params.requestId, undefined, params.instance);
    const moved = await reassignKnowledgeGraphGroup(params.organizationId, parsed.data);
    if (params.auditLog) {
      params.auditLog.organizationId = params.organizationId;
      params.auditLog.targetId = moved.knowledgeGraphId ?? params.organizationId;
      params.auditLog.newObject = {
        knowledgeGraphId: moved.knowledgeGraphId,
        workspaceCount: moved.workspaceIds.length,
        datasetCount: moved.datasetIds.length,
      };
    }
    return successResponse(moved, { requestId: params.requestId });
  });
