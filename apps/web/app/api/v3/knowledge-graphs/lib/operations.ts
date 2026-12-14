import "server-only";
import {
  createdResponse,
  problemBadRequest,
  problemForbidden,
  successResponse,
} from "@/app/api/v3/lib/response";
import { filterReadableKnowledgeGraphIds } from "@/lib/authorization/knowledge-graph-list";
import {
  ZArchiveKnowledgeGraph,
  archiveKnowledgeGraph,
  getKnowledgeGraphArchiveImpact,
} from "@/modules/ee/knowledge-graphs/lib/archive";
import { setDefaultKnowledgeGraph } from "@/modules/ee/knowledge-graphs/lib/default";
import { ZSetDefaultKnowledgeGraphInput } from "@/modules/ee/knowledge-graphs/lib/schemas";
import {
  createKnowledgeGraph,
  getKnowledgeGraph,
  getKnowledgeGraphSummaries,
  updateKnowledgeGraph,
} from "@/modules/ee/knowledge-graphs/lib/service";
import {
  type TV3KnowledgeGraphRequest,
  authorizeKnowledgeGraph,
  authorizeKnowledgeGraphOrganization,
  runKnowledgeGraphOperation,
} from "./access";

export const getV3KnowledgeGraph = (
  params: TV3KnowledgeGraphRequest & { knowledgeGraphId: string }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.read", async () => {
    const access = await authorizeKnowledgeGraph(params, params.knowledgeGraphId, "read");
    if (access instanceof Response) return access;
    const graph = await getKnowledgeGraph(access.organizationId, params.knowledgeGraphId);
    return graph
      ? successResponse(graph, { requestId: params.requestId })
      : problemForbidden(params.requestId, undefined, params.instance);
  });

export const listV3KnowledgeGraphs = (
  params: TV3KnowledgeGraphRequest & { organizationId: string }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.list", async () => {
    const access = await authorizeKnowledgeGraphOrganization(params, params.organizationId, "read");
    if (access instanceof Response) return access;
    const graphs = await getKnowledgeGraphSummaries(access.organizationId);
    const allowed = await filterReadableKnowledgeGraphIds(
      access.actor,
      access.organizationId,
      graphs.map((graph) => graph.id)
    );
    return successResponse(
      graphs.filter((graph) => allowed.has(graph.id)),
      { requestId: params.requestId }
    );
  });

const recordGraphWrite = (
  params: TV3KnowledgeGraphRequest,
  organizationId: string,
  graph: { id: string; revision?: number }
) => {
  if (!params.auditLog) return;
  params.auditLog.organizationId = organizationId;
  params.auditLog.targetId = graph.id;
  params.auditLog.newObject = {
    knowledgeGraphId: graph.id,
    ...(graph.revision ? { revision: graph.revision } : {}),
  };
};

export const createV3KnowledgeGraph = (
  params: TV3KnowledgeGraphRequest & { organizationId: string; body: unknown }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.create", async () => {
    const access = await authorizeKnowledgeGraphOrganization(params, params.organizationId, "create");
    if (access instanceof Response) return access;
    const graph = await createKnowledgeGraph(access.organizationId, params.body);
    recordGraphWrite(params, access.organizationId, graph);
    return createdResponse(graph, {
      requestId: params.requestId,
      location: `/api/v3/knowledge-graphs/${graph.id}`,
    });
  });

export const updateV3KnowledgeGraph = (
  params: TV3KnowledgeGraphRequest & { knowledgeGraphId: string; body: unknown }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.update", async () => {
    const access = await authorizeKnowledgeGraph(params, params.knowledgeGraphId, "manage");
    if (access instanceof Response) return access;
    const graph = await updateKnowledgeGraph(access.organizationId, params.knowledgeGraphId, params.body);
    recordGraphWrite(params, access.organizationId, graph);
    return successResponse(graph, { requestId: params.requestId });
  });

export const getV3KnowledgeGraphArchiveImpact = (
  params: TV3KnowledgeGraphRequest & { knowledgeGraphId: string }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.archiveImpact", async () => {
    const access = await authorizeKnowledgeGraph(params, params.knowledgeGraphId, "manage");
    if (access instanceof Response) return access;
    return successResponse(
      await getKnowledgeGraphArchiveImpact(access.organizationId, params.knowledgeGraphId),
      { requestId: params.requestId }
    );
  });

export const archiveV3KnowledgeGraph = (
  params: TV3KnowledgeGraphRequest & { knowledgeGraphId: string; body: unknown }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.archive", async () => {
    const access = await authorizeKnowledgeGraph(params, params.knowledgeGraphId, "manage");
    if (access instanceof Response) return access;
    const parsed = ZArchiveKnowledgeGraph.safeParse(params.body);
    if (!parsed.success)
      return problemBadRequest(params.requestId, "Invalid Knowledge Graph archive request", {
        instance: params.instance,
      });
    if (parsed.data.replacementKnowledgeGraphId) {
      const replacement = await authorizeKnowledgeGraph(
        params,
        parsed.data.replacementKnowledgeGraphId,
        "manage"
      );
      if (replacement instanceof Response || replacement.organizationId !== access.organizationId)
        return problemForbidden(params.requestId, undefined, params.instance);
    }
    const graph = await archiveKnowledgeGraph(access.organizationId, params.knowledgeGraphId, parsed.data);
    recordGraphWrite(params, access.organizationId, graph);
    return successResponse(graph, { requestId: params.requestId });
  });

/** Makes a graph the organization's default; the same Manage check as archiving it. */
export const setV3KnowledgeGraphDefault = (
  params: TV3KnowledgeGraphRequest & { knowledgeGraphId: string; body?: unknown }
): Promise<Response> =>
  runKnowledgeGraphOperation(params, "knowledgeGraphs.setDefault", async () => {
    const access = await authorizeKnowledgeGraph(params, params.knowledgeGraphId, "manage");
    if (access instanceof Response) return access;
    const parsed = ZSetDefaultKnowledgeGraphInput.safeParse(params.body);
    if (!parsed.success) return problemBadRequest(params.requestId, "Invalid Knowledge Graph update token");
    const graph = await setDefaultKnowledgeGraph(
      access.organizationId,
      params.knowledgeGraphId,
      parsed.data.expectedUpdatedAt
    );
    recordGraphWrite(params, access.organizationId, graph);
    // Say what changed: which graph became the default, and which one stopped being it.
    if (params.auditLog)
      params.auditLog.newObject = {
        knowledgeGraphId: graph.id,
        isDefault: true,
        previousDefaultId: graph.previousDefaultId,
      };
    return successResponse(graph, { requestId: params.requestId });
  });
