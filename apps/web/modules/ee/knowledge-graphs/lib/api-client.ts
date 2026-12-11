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
import type { TKnowledgeGraphCredentialAccess } from "./credential-editor";
import type { TKnowledgeGraphCredentialAccessInput } from "./credential-schemas";

export type TKnowledgeGraph = KnowledgeGraphResourceZodType;
export type TKnowledgeGraphSummary = KnowledgeGraphSummaryZodType;
export type TKnowledgeGraphGroup = KnowledgeGraphGroupZodType;
export type TKnowledgeGraphGroupTarget = KnowledgeGraphGroupTargetZodType;
export type TKnowledgeGraphCredentialChoice = { type: "apiKey" | "mcpGrant"; id: string; name: string };
export type TKnowledgeGraphChoicePage = { items: { id: string; name: string }[]; nextCursor: string | null };
const base = "/api/v3/knowledge-graphs";
const graphPath = (id: string) => `${base}/${encodeURIComponent(id)}`;

export const knowledgeGraphKeys = {
  all: ["knowledge-graphs"] as const,
  credentialOptions: (
    organizationId: string,
    type: TKnowledgeGraphCredentialChoice["type"],
    search: string,
    after?: string
  ) => ["knowledge-graphs", "credential-options", organizationId, type, search, after] as const,
  credential: (organizationId: string, type: TKnowledgeGraphCredentialChoice["type"], id: string) =>
    ["knowledge-graphs", "credential", organizationId, type, id] as const,
  list: (organizationId: string) => ["knowledge-graphs", "list", organizationId] as const,
  detail: (organizationId: string, id: string) => ["knowledge-graphs", "detail", organizationId, id] as const,
  archive: (organizationId: string, id: string) =>
    ["knowledge-graphs", "archive", organizationId, id] as const,
  targets: (
    organizationId: string,
    type: TKnowledgeGraphGroupTarget["type"],
    search: string,
    after?: string
  ) => ["knowledge-graphs", "targets", organizationId, type, search, after] as const,
};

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

export const listKnowledgeGraphAssignmentTargets = (
  organizationId: string,
  type: TKnowledgeGraphGroupTarget["type"],
  search: string,
  after?: string,
  signal?: AbortSignal
) =>
  getApiData<TKnowledgeGraphChoicePage>(
    buildApiUrl("/api/internal/knowledge-graph-assignment-targets", { organizationId, type, search, after }),
    { signal }
  );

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

const credentialBase = "/api/internal/knowledge-graph-credentials";
const credentialPath = (choice: Pick<TKnowledgeGraphCredentialChoice, "type" | "id">) =>
  `${credentialBase}/${choice.type}/${encodeURIComponent(choice.id)}`;

export const listKnowledgeGraphCredentialOptions = (
  organizationId: string,
  type: TKnowledgeGraphCredentialChoice["type"],
  search: string,
  after?: string,
  signal?: AbortSignal
) =>
  getApiData<TKnowledgeGraphChoicePage>(
    buildApiUrl(`${credentialBase}/options`, { organizationId, type, search, after }),
    { signal }
  );

export const readKnowledgeGraphCredential = (
  organizationId: string,
  choice: TKnowledgeGraphCredentialChoice,
  signal?: AbortSignal
) =>
  getApiData<TKnowledgeGraphCredentialAccess>(buildApiUrl(credentialPath(choice), { organizationId }), {
    signal,
  });

export const updateKnowledgeGraphCredential = (
  organizationId: string,
  choice: TKnowledgeGraphCredentialChoice,
  body: TKnowledgeGraphCredentialAccessInput
) =>
  sendApiRequest<TKnowledgeGraphCredentialAccess>(buildApiUrl(credentialPath(choice), { organizationId }), {
    method: "PATCH",
    body,
  });
