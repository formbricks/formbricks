import "server-only";
import { findUnprojectedSourceRefs, summarizeObservation } from "./backfill-diff";
import type { TAuthzedSourceRef } from "./backfill-diff";
import type { TAuthzedOrganizationSource } from "./backfill-source";
import type { TAuthzedClient, TAuthzedRelationship } from "./client";
import { AUTHZED_TARGET_CHUNK_SIZE } from "./constants";
import { readKnowledgeGraphCredentialRelationships } from "./knowledge-graph-credential-observation";
import type { TKnowledgeGraphMcpIdPageReader } from "./knowledge-graph-mcp-source";
import { AuthzedProjectionInvalidSourceError } from "./projection";

/** Keep both source enumeration and repair bounded without loading every connection in an organization. */
export const visitKnowledgeGraphMcpGrantPages = async (
  organizationId: string,
  readPage: TKnowledgeGraphMcpIdPageReader,
  visit: (ids: ReadonlyArray<string>) => Promise<boolean>
): Promise<void> => {
  let afterId: string | undefined;
  let throughId: string | undefined;
  for (;;) {
    const page = await readPage(organizationId, afterId, throughId);
    if (page.ids.length === 0) return;
    if (
      page.ids.length > AUTHZED_TARGET_CHUNK_SIZE ||
      !page.throughId ||
      (throughId !== undefined && throughId !== page.throughId) ||
      page.ids.some((id, i) => id <= (i ? page.ids[i - 1] : (afterId ?? "")) || id > page.throughId!)
    ) {
      throw new AuthzedProjectionInvalidSourceError();
    }
    throughId = page.throughId;
    if (!(await visit(page.ids))) return;
    afterId = page.ids[page.ids.length - 1];
  }
};

/** Global OAuth connections are shared: an organization audit observes only its receiving graph identities. */
export const auditKnowledgeGraphMcpCredentials = async (
  args: Readonly<{
    organizationId: string;
    client: Pick<TAuthzedClient, "readRelationships">;
    source: TAuthzedOrganizationSource;
    readPage: TKnowledgeGraphMcpIdPageReader;
    readSource: (grantId: string) => Promise<ReadonlyArray<TAuthzedRelationship>>;
    auditMissing: boolean;
    onMissing: (refs: ReadonlyArray<TAuthzedSourceRef>) => void;
    onObserved: (rows: ReadonlyArray<TAuthzedRelationship>) => Promise<void>;
  }>
): Promise<void> => {
  const graphs = new Set(args.source.knowledgeGraphIds);
  const organizations = new Set(args.source.knowledgeGraphOrganizationIds);
  const receives = ({ resource }: TAuthzedRelationship) =>
    resource.objectType === "knowledge_graph"
      ? graphs.has(resource.objectId)
      : organizations.has(resource.objectId);
  await visitKnowledgeGraphMcpGrantPages(args.organizationId, args.readPage, async (ids) => {
    for (const id of ids) {
      const expected = (await args.readSource(id)).filter(receives);
      const observed = (
        await readKnowledgeGraphCredentialRelationships(args.client, {
          objectType: "mcp_grant",
          objectId: id,
        })
      ).filter(receives);
      if (args.auditMissing)
        args.onMissing(
          findUnprojectedSourceRefs(
            summarizeObservation(expected).sourceRefs,
            summarizeObservation(observed).sourceRefs
          )
        );
      await args.onObserved(observed);
    }
    return true;
  });
};
