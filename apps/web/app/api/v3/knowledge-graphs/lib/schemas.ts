import { z } from "zod";
import { zGetKnowledgeGraphV3Path, zListKnowledgeGraphsV3Query } from "@formbricks/api-v3-schemas";

export {
  ZCreateKnowledgeGraphInput as ZKnowledgeGraphCreateBody,
  ZUpdateKnowledgeGraphInput as ZKnowledgeGraphUpdateBody,
} from "@/modules/ee/knowledge-graphs/lib/schemas";
export { ZArchiveKnowledgeGraph as ZKnowledgeGraphArchiveBody } from "@/modules/ee/knowledge-graphs/lib/archive";
export const ZKnowledgeGraphParams = z.strictObject(zGetKnowledgeGraphV3Path.shape);
export const ZKnowledgeGraphListQuery = z.strictObject(zListKnowledgeGraphsV3Query.shape);
export const ZKnowledgeGraphEmptyQuery = z.strictObject({});
