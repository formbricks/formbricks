import type { Workspace } from "@formbricks/database/prisma-browser";

/**
 * A workspace row without its Custom CSS columns (source, compiled output and the previous revision, up
 * to ~400 KB). The general workspace getters omit them so they never reach the browser; Custom CSS is
 * read through `getWorkspaceCustomCssRecord` instead (ENG-2949).
 */
// Knowledge Graph identity is read through its own authorized settings/context operation. Existing
// presentation objects (including survey authoring) do not gain that unrelated required property.
export type TWorkspaceWithoutCustomCss = Omit<
  Workspace,
  "customCss" | "customCssPrevious" | "knowledgeGraphId"
>;
