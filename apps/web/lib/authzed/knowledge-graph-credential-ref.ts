import type { TAuthzedRelationship } from "./client";

export type TKnowledgeGraphCredentialRef =
  | Readonly<{
      kind: "knowledgeGraphApiKeyGrant";
      apiKeyId: string;
      graphId: string;
      permission: "read" | "manage";
    }>
  | Readonly<{
      kind: "knowledgeGraphApiKeyOrganization";
      apiKeyId: string;
      organizationId: string;
      permission: "read" | "create";
    }>;

const RELATION_BY_PERMISSION = {
  read: "api_key_reader",
  manage: "api_key_manager",
  create: "api_key_creator",
} as const;

/** Exact deletion scope for an operator-approved orphan target; unrelated grants stay untouched. */
export const knowledgeGraphCredentialRelationship = (
  ref: TKnowledgeGraphCredentialRef
): TAuthzedRelationship => ({
  resource:
    ref.kind === "knowledgeGraphApiKeyGrant"
      ? { objectType: "knowledge_graph", objectId: ref.graphId }
      : { objectType: "knowledge_graph_organization", objectId: ref.organizationId },
  relation: RELATION_BY_PERMISSION[ref.permission],
  subject: { objectType: "api_key", objectId: ref.apiKeyId },
});

/** A named relation implies the precise grant, rather than merely the existence of its credential. */
export const toKnowledgeGraphCredentialRef = ({
  resource,
  relation,
  subject,
}: TAuthzedRelationship): TKnowledgeGraphCredentialRef | null => {
  if (subject.objectType !== "api_key" || subject.relation) return null;
  if (
    resource.objectType === "knowledge_graph" &&
    (relation === "api_key_reader" || relation === "api_key_manager")
  ) {
    return {
      kind: "knowledgeGraphApiKeyGrant",
      apiKeyId: subject.objectId,
      graphId: resource.objectId,
      permission: relation === "api_key_manager" ? "manage" : "read",
    };
  }
  if (
    resource.objectType === "knowledge_graph_organization" &&
    (relation === "api_key_reader" || relation === "api_key_creator")
  ) {
    return {
      kind: "knowledgeGraphApiKeyOrganization",
      apiKeyId: subject.objectId,
      organizationId: resource.objectId,
      permission: relation === "api_key_creator" ? "create" : "read",
    };
  }
  return null;
};
