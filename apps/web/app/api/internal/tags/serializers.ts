import type { TTag } from "@formbricks/types/tags";

/** A workspace tag, as the response card's tag picker adds it. */
export type TTagResource = {
  id: string;
  name: string;
  workspaceId: string;
  createdAt: string;
  updatedAt: string;
};

export const serializeTag = (tag: TTag): TTagResource => ({
  id: tag.id,
  name: tag.name,
  workspaceId: tag.workspaceId,
  createdAt: tag.createdAt.toISOString(),
  updatedAt: tag.updatedAt.toISOString(),
});

/** A workspace tag as the tags settings page lists it, with the responses carrying it. */
export type TCountedTagResource = TTagResource & {
  /** Responses currently carrying this tag that the caller may read. Zero when none do. */
  count: number;
};

export const serializeCountedTag = (tag: TTag, count: number): TCountedTagResource => ({
  ...serializeTag(tag),
  count,
});
