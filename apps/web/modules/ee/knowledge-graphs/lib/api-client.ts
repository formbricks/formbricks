import type {
  KnowledgeGraphArchiveImpactZodType,
  KnowledgeGraphArchiveRequestZodType,
  KnowledgeGraphArchiveResultZodType,
  KnowledgeGraphCreateRequestZodType,
  KnowledgeGraphGroupReassignRequestZodType,
  KnowledgeGraphGroupTargetZodType,
  KnowledgeGraphGroupZodType,
  KnowledgeGraphResourceZodType,
  KnowledgeGraphSummaryZodType,
  KnowledgeGraphUpdateRequestZodType,
} from "@formbricks/api-v3-schemas";
import { buildApiUrl, getApiData, sendApiRequest } from "@/modules/api/lib/internal-api-client";
import type { TKnowledgeGraphWorkspace } from "./workspace-assignments";

export type TKnowledgeGraph = KnowledgeGraphResourceZodType;
export type TKnowledgeGraphSummary = KnowledgeGraphSummaryZodType;
export type TKnowledgeGraphGroup = KnowledgeGraphGroupZodType;
export type TKnowledgeGraphGroupTarget = KnowledgeGraphGroupTargetZodType;
const base = "/api/v3/knowledge-graphs";
const graphPath = (id: string) => `${base}/${encodeURIComponent(id)}`;

export const knowledgeGraphKeys = {
  all: ["knowledge-graphs"] as const,
  workspaces: (organizationId: string) => ["knowledge-graphs", "workspaces", organizationId] as const,
  list: (organizationId: string) => ["knowledge-graphs", "list", organizationId] as const,
  detail: (organizationId: string, id: string) => ["knowledge-graphs", "detail", organizationId, id] as const,
  archive: (organizationId: string, id: string) =>
    ["knowledge-graphs", "archive", organizationId, id] as const,
};

export const listKnowledgeGraphWorkspaces = (organizationId: string, signal?: AbortSignal) =>
  getApiData<TKnowledgeGraphWorkspace[]>(
    buildApiUrl("/api/internal/knowledge-graphs/workspaces", { organizationId }),
    { signal }
  );

export const listKnowledgeGraphs = (organizationId: string, signal?: AbortSignal) =>
  getApiData<TKnowledgeGraphSummary[]>(buildApiUrl(base, { organizationId }), { signal });

export const readKnowledgeGraph = (id: string, signal?: AbortSignal) =>
  getApiData<TKnowledgeGraph>(graphPath(id), { signal });

export const createKnowledgeGraphRequest = (
  organizationId: string,
  body: KnowledgeGraphCreateRequestZodType
) => sendApiRequest<TKnowledgeGraph>(buildApiUrl(base, { organizationId }), { method: "POST", body });

export const updateKnowledgeGraphRequest = (id: string, body: KnowledgeGraphUpdateRequestZodType) =>
  sendApiRequest<TKnowledgeGraph>(graphPath(id), { method: "PATCH", body });

export const readKnowledgeGraphArchiveImpact = (id: string, signal?: AbortSignal) =>
  getApiData<KnowledgeGraphArchiveImpactZodType>(`${graphPath(id)}/archive`, { signal });

export const archiveKnowledgeGraphRequest = (id: string, body: KnowledgeGraphArchiveRequestZodType) =>
  sendApiRequest<KnowledgeGraphArchiveResultZodType>(`${graphPath(id)}/archive`, { method: "POST", body });

export const previewKnowledgeGraphAssignment = (organizationId: string, target: TKnowledgeGraphGroupTarget) =>
  sendApiRequest<TKnowledgeGraphGroup>(buildApiUrl(`${base}/assignment-group/preview`, { organizationId }), {
    method: "POST",
    body: { target },
  });

export const reassignKnowledgeGraphRequest = (
  organizationId: string,
  body: KnowledgeGraphGroupReassignRequestZodType
) =>
  sendApiRequest<TKnowledgeGraphGroup>(buildApiUrl(`${base}/assignment-group`, { organizationId }), {
    method: "PATCH",
    body,
  });

/** Make a graph the organization's default (session only). */
export const setDefaultKnowledgeGraphRequest = (id: string, expectedUpdatedAt: string) =>
  sendApiRequest<{ id: string; isDefault: boolean; updatedAt: string }>(
    `/api/internal/knowledge-graphs/${encodeURIComponent(id)}/default`,
    {
      method: "POST",
      body: { expectedUpdatedAt },
    }
  );
