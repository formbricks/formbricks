/** Row locks outlive each graph credential write's gRPC deadline by this bounded margin. */
export const KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS = 30_000;
export const KNOWLEDGE_GRAPH_CREDENTIAL_WRITE_MARGIN_MS = 5_000;
/** A save may first wait for a projector's shared lock, then perform its own narrowing. */
export const KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS =
  KNOWLEDGE_GRAPH_CREDENTIAL_PROJECTION_TIMEOUT_MS + 15_000;
