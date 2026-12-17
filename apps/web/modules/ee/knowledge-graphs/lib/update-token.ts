/** Every graph write advances its editing token, including when the persisted clock is ahead. */
export const nextKnowledgeGraphUpdatedAt = (previous: Date): Date =>
  new Date(Math.max(Date.now(), previous.getTime() + 1));
