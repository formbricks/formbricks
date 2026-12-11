import "server-only";
import { findUnprojectedSourceRefs, summarizeObservation } from "./backfill-diff";
import type { TAuthzedSourceRef } from "./backfill-diff";
import type { TAuthzedOrganizationSource } from "./backfill-source";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import { readKnowledgeGraphApiKeyRelationships } from "./knowledge-graph-credential-observation";
import { forEachRelationshipPage } from "./relationship-reads";

/**
 * Stream graph credentials independently of the organization identity snapshot. Ten thousand named
 * credentials on a graph must not overflow the identity audit's per-unit relationship budget.
 * The receiving graph sweep also finds forged grants issued to another organization's credential.
 */
export const auditKnowledgeGraphCredentials = async ({
  client,
  source,
  readSource,
  auditMissing,
  auditReceivingGraphs,
  onMissing,
  onObserved,
}: Readonly<{
  client: Pick<TAuthzedClient, "readRelationships">;
  source: TAuthzedOrganizationSource;
  readSource: (apiKeyId: string) => Promise<ReadonlyArray<TAuthzedRelationship>>;
  auditMissing: boolean;
  auditReceivingGraphs: boolean;
  onMissing: (refs: ReadonlyArray<TAuthzedSourceRef>) => void;
  onObserved: (rows: ReadonlyArray<TAuthzedRelationship>) => Promise<void>;
}>): Promise<void> => {
  for (const apiKeyId of source.apiKeyIds) {
    const expected = await readSource(apiKeyId);
    const observed = await readKnowledgeGraphApiKeyRelationships(client, apiKeyId);
    if (auditMissing) {
      onMissing(
        findUnprojectedSourceRefs(
          summarizeObservation(expected).sourceRefs,
          summarizeObservation(observed).sourceRefs
        )
      );
    }
    await onObserved(observed);
  }
  if (!auditReceivingGraphs) return;
  const resources = [
    ...source.knowledgeGraphIds.map((resourceId) => ({ resourceType: "knowledge_graph", resourceId })),
    ...source.knowledgeGraphOrganizationIds.map((resourceId) => ({
      resourceType: "knowledge_graph_organization",
      resourceId,
    })),
  ];
  for (const filter of resources) {
    await forEachRelationshipPage(client, filter, async (rows) => {
      await onObserved(
        rows.filter(({ subject }) => subject.objectType === "api_key" || subject.objectType === "mcp_grant")
      );
    });
  }
};
