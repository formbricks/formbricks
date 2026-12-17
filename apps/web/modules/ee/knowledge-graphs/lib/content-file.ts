import type { TFunction } from "i18next";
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

export const getKnowledgeGraphImportErrorMessage = (
  code: KnowledgeGraphContentFileError["code"],
  t: TFunction
) =>
  code === "file_limit"
    ? t("knowledge_graphs.import_file_limit")
    : t("knowledge_graphs.import_invalid_content");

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

/** The export's file name: "Retail stores" → "retail_stores_formbricks_knowledge_graph.json". */
export const knowledgeGraphContentFileName = (name?: string) => {
  const slug = (name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  const prefix = slug ? `${slug}_` : "";
  return `${prefix}formbricks_knowledge_graph.json`;
};
