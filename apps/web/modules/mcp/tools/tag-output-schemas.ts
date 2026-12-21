import { z } from "zod";
import type { TCountedTagResource } from "@/app/api/internal/tags/serializers";
import { mcpToolOutput } from "./output-schemas";

/** Output schemas for the tag tools, apart from the inputs so the strict-input test covers only inputs. */

/**
 * A tag as `GET /api/internal/tags` answers it. Tags are not in the public OpenAPI document, so there is no
 * generated Zod schema; it is typed against the serializer's `TCountedTagResource` instead: a field the
 * serializer adds or drops fails the typecheck here.
 */
const ZMcpTagResource = z
  .object({
    id: z.string(),
    name: z.string(),
    workspaceId: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    count: z.number().int(),
  })
  .loose() satisfies z.ZodType<TCountedTagResource>;

export const ZMcpTagListOutput = mcpToolOutput(z.array(ZMcpTagResource));
export const ZMcpTagOutput = mcpToolOutput(ZMcpTagResource);
export const ZMcpTagMergeOutput = mcpToolOutput(z.object({ id: z.string() }).loose());
