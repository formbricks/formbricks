import type { TAuthzedRelationship } from "./client";

export type TKnowledgeGraphMcpRef =
  | Readonly<{
      kind: "knowledgeGraphMcpGrant";
      grantId: string;
      graphId: string;
      permission: "read" | "manage";
    }>
  | Readonly<{
      kind: "knowledgeGraphMcpOrganization";
      grantId: string;
      organizationId: string;
      permission: "read" | "create";
    }>;

const RELATIONS = { read: "mcp_reader", manage: "mcp_manager", create: "mcp_creator" } as const;

/** An approved orphan authorizes only this exact relation, never the connection's other organizations. */
export const knowledgeGraphMcpRelationship = (ref: TKnowledgeGraphMcpRef): TAuthzedRelationship => ({
  resource:
    ref.kind === "knowledgeGraphMcpGrant"
      ? { objectType: "knowledge_graph", objectId: ref.graphId }
      : { objectType: "knowledge_graph_organization", objectId: ref.organizationId },
  relation: RELATIONS[ref.permission],
  subject: { objectType: "mcp_grant", objectId: ref.grantId },
});

export const toKnowledgeGraphMcpRef = ({
  resource,
  relation,
  subject,
}: TAuthzedRelationship): TKnowledgeGraphMcpRef | null => {
  if (subject.objectType !== "mcp_grant" || subject.relation) return null;
  if (
    resource.objectType === "knowledge_graph" &&
    (relation === "mcp_reader" || relation === "mcp_manager")
  ) {
    return {
      kind: "knowledgeGraphMcpGrant",
      grantId: subject.objectId,
      graphId: resource.objectId,
      permission: relation === "mcp_manager" ? "manage" : "read",
    };
  }
  if (
    resource.objectType === "knowledge_graph_organization" &&
    (relation === "mcp_reader" || relation === "mcp_creator")
  ) {
    return {
      kind: "knowledgeGraphMcpOrganization",
      grantId: subject.objectId,
      organizationId: resource.objectId,
      permission: relation === "mcp_creator" ? "create" : "read",
    };
  }
  return null;
};
