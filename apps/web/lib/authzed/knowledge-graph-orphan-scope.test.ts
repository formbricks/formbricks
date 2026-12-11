import { expect, test } from "vitest";
import type { TAuthzedRelationship } from "./client";
import {
  knowledgeGraphCredentialRelationship,
  toKnowledgeGraphCredentialRef,
} from "./knowledge-graph-credential-ref";
import { knowledgeGraphMcpRelationship, toKnowledgeGraphMcpRef } from "./knowledge-graph-mcp-ref";

test("an approved graph orphan preserves its exact credential, resource and permission", () => {
  const cases = [
    {
      resource: { objectType: "knowledge_graph", objectId: "graph-a" },
      relation: "api_key_reader",
      subject: { objectType: "api_key", objectId: "key-a" },
      ref: { kind: "knowledgeGraphApiKeyGrant", apiKeyId: "key-a", graphId: "graph-a", permission: "read" },
    },
    {
      resource: { objectType: "knowledge_graph", objectId: "graph-b" },
      relation: "api_key_manager",
      subject: { objectType: "api_key", objectId: "key-b" },
      ref: { kind: "knowledgeGraphApiKeyGrant", apiKeyId: "key-b", graphId: "graph-b", permission: "manage" },
    },
    {
      resource: { objectType: "knowledge_graph_organization", objectId: "org-a" },
      relation: "api_key_reader",
      subject: { objectType: "api_key", objectId: "key-a" },
      ref: {
        kind: "knowledgeGraphApiKeyOrganization",
        apiKeyId: "key-a",
        organizationId: "org-a",
        permission: "read",
      },
    },
    {
      resource: { objectType: "knowledge_graph_organization", objectId: "org-b" },
      relation: "api_key_creator",
      subject: { objectType: "api_key", objectId: "key-b" },
      ref: {
        kind: "knowledgeGraphApiKeyOrganization",
        apiKeyId: "key-b",
        organizationId: "org-b",
        permission: "create",
      },
    },
  ] as const;
  for (const { ref, ...relationship } of cases) {
    expect(toKnowledgeGraphCredentialRef(relationship)).toEqual(ref);
    expect(knowledgeGraphCredentialRelationship(ref)).toEqual(relationship);
  }
});

test("an approved MCP orphan preserves its exact connection, resource and permission", () => {
  const cases = [
    {
      resource: { objectType: "knowledge_graph", objectId: "graph-a" },
      relation: "mcp_reader",
      subject: { objectType: "mcp_grant", objectId: "grant-a" },
      ref: { kind: "knowledgeGraphMcpGrant", grantId: "grant-a", graphId: "graph-a", permission: "read" },
    },
    {
      resource: { objectType: "knowledge_graph", objectId: "graph-b" },
      relation: "mcp_manager",
      subject: { objectType: "mcp_grant", objectId: "grant-b" },
      ref: { kind: "knowledgeGraphMcpGrant", grantId: "grant-b", graphId: "graph-b", permission: "manage" },
    },
    {
      resource: { objectType: "knowledge_graph_organization", objectId: "org-a" },
      relation: "mcp_reader",
      subject: { objectType: "mcp_grant", objectId: "grant-a" },
      ref: {
        kind: "knowledgeGraphMcpOrganization",
        grantId: "grant-a",
        organizationId: "org-a",
        permission: "read",
      },
    },
    {
      resource: { objectType: "knowledge_graph_organization", objectId: "org-b" },
      relation: "mcp_creator",
      subject: { objectType: "mcp_grant", objectId: "grant-b" },
      ref: {
        kind: "knowledgeGraphMcpOrganization",
        grantId: "grant-b",
        organizationId: "org-b",
        permission: "create",
      },
    },
  ] as const;
  for (const { ref, ...relationship } of cases) {
    expect(toKnowledgeGraphMcpRef(relationship)).toEqual(ref);
    expect(knowledgeGraphMcpRelationship(ref)).toEqual(relationship);
  }
});

test("an orphan scope never authorizes a userset, another subject kind or another resource relation", () => {
  const relationships: TAuthzedRelationship[] = [
    {
      resource: { objectType: "knowledge_graph", objectId: "g" },
      relation: "api_key_reader",
      subject: { objectType: "api_key", objectId: "k", relation: "member" },
    },
    {
      resource: { objectType: "knowledge_graph", objectId: "g" },
      relation: "mcp_reader",
      subject: { objectType: "mcp_grant", objectId: "m", relation: "member" },
    },
    {
      resource: { objectType: "knowledge_graph", objectId: "g" },
      relation: "api_key_reader",
      subject: { objectType: "user", objectId: "u" },
    },
    {
      resource: { objectType: "knowledge_graph", objectId: "g" },
      relation: "api_key_creator",
      subject: { objectType: "api_key", objectId: "k" },
    },
    {
      resource: { objectType: "knowledge_graph_organization", objectId: "o" },
      relation: "api_key_manager",
      subject: { objectType: "api_key", objectId: "k" },
    },
    {
      resource: { objectType: "workspace", objectId: "w" },
      relation: "api_key_reader",
      subject: { objectType: "api_key", objectId: "k" },
    },
    {
      resource: { objectType: "knowledge_graph", objectId: "g" },
      relation: "mcp_creator",
      subject: { objectType: "mcp_grant", objectId: "m" },
    },
    {
      resource: { objectType: "knowledge_graph_organization", objectId: "o" },
      relation: "mcp_manager",
      subject: { objectType: "mcp_grant", objectId: "m" },
    },
    {
      resource: { objectType: "workspace", objectId: "w" },
      relation: "mcp_reader",
      subject: { objectType: "mcp_grant", objectId: "m" },
    },
  ];
  for (const relationship of relationships) {
    expect(toKnowledgeGraphCredentialRef(relationship)).toBeNull();
    expect(toKnowledgeGraphMcpRef(relationship)).toBeNull();
  }
});
