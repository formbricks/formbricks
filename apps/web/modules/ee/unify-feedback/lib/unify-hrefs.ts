/** The sections of a workspace's Unify area, each a page under `/workspaces/{id}/unify/`. */
export type TUnifySection = "sources" | "feedback-records" | "comment-explorer" | "taxonomy";

/** The address of a Unify section: where its navigation, and a link from elsewhere, point. */
export const getUnifySectionHref = (workspaceId: string, section: TUnifySection): string =>
  `/workspaces/${workspaceId}/unify/${section}`;
