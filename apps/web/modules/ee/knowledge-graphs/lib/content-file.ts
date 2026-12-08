import {
  KNOWLEDGE_GRAPH_LIMITS,
  type TKnowledgeGraphDocument,
  ZKnowledgeGraphDocument,
  ZStoredKnowledgeGraphDocument,
} from "./document";

export class KnowledgeGraphContentFileError extends Error {
  override name = "KnowledgeGraphContentFileError";
  constructor(readonly code: "file_limit" | "invalid_content") {
    super(code);
  }
}

export const readKnowledgeGraphContentFile = async (file: Pick<File, "size" | "arrayBuffer">) => {
  if (file.size > KNOWLEDGE_GRAPH_LIMITS.importFileBytes)
    throw new KnowledgeGraphContentFileError("file_limit");
  try {
    const bytes = await file.arrayBuffer();
    const content: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return ZKnowledgeGraphDocument.parse(content);
  } catch {
    // JSON diagnostics can contain complete document values. Expose only a safe category.
    throw new KnowledgeGraphContentFileError("invalid_content");
  }
};

export const serializeKnowledgeGraphContentFile = (graph: { document: TKnowledgeGraphDocument }) =>
  JSON.stringify(ZStoredKnowledgeGraphDocument.parse(graph.document));
