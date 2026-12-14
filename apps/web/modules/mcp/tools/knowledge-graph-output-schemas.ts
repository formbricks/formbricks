import { z } from "zod";
import {
  zKnowledgeGraphArchiveImpact,
  zKnowledgeGraphArchiveResult,
  zKnowledgeGraphGroup,
  zKnowledgeGraphResource,
  zKnowledgeGraphSummary,
} from "@formbricks/api-v3-schemas";
import { mcpToolOutput } from "./output-schemas";

export const ZMcpKnowledgeGraphGroupOutput = mcpToolOutput(zKnowledgeGraphGroup);
export const ZMcpKnowledgeGraphOutput = mcpToolOutput(zKnowledgeGraphResource);
export const ZMcpKnowledgeGraphListOutput = mcpToolOutput(z.array(zKnowledgeGraphSummary).max(100));
export const ZMcpKnowledgeGraphArchiveImpactOutput = mcpToolOutput(zKnowledgeGraphArchiveImpact);
export const ZMcpKnowledgeGraphArchiveOutput = mcpToolOutput(zKnowledgeGraphArchiveResult);
