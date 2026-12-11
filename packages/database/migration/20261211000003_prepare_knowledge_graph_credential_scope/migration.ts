import type { AutocommitDataMigrationScript } from "../../src/scripts/migration-runner";
import { API_KEY_KNOWLEDGE_GRAPH_SCOPE_INDEX, ensureOnlineIndexes } from "../../src/scripts/online-indexes";

/** Build the live ApiKey reference index online before the new composite FK is installed. */
export const prepareKnowledgeGraphCredentialScope: AutocommitDataMigrationScript = {
  id: "vaxgzaulyrqocedonkgscope",
  type: "data",
  name: "20261211000003_prepare_knowledge_graph_credential_scope",
  transactional: false,
  run: async ({ databaseUrl, signal }) => {
    signal.throwIfAborted();
    if (!databaseUrl) throw new Error("The migration database connection is required for online indexing");
    await ensureOnlineIndexes(databaseUrl, [API_KEY_KNOWLEDGE_GRAPH_SCOPE_INDEX]);
    signal.throwIfAborted();
  },
};
