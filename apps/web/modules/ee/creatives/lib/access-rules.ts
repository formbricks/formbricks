/**
 * What each Creatives access level allows (ENG-6602). `getCreativesAccess` (`access.ts`, server only)
 * decides the level; these rules are pure so the API v3 routes, the MCP tools and the client UI all read
 * the same definition.
 *
 * - `full`: the organization has Creatives (the Cloud plan's `creatives` key, or a self-hosted licence
 *   that includes them). Everything is allowed.
 * - `none`: it doesn't. Every surface is hidden or answers 403/404, on Cloud and self-hosted alike: a
 *   licence that drops Creatives hides them like any other feature (ADR 0103), and nothing is deleted, so
 *   they come back as they were once the licence includes Creatives again.
 */
export type TCreativesAccess = "full" | "none";

/** Everything a surface can do to creatives. A PATCH, status changes included, is an `update`. */
export type TCreativesOperation =
  | "list"
  | "get"
  | "stats"
  | "create"
  | "update"
  | "delete"
  | "archive"
  | "restore"
  | "duplicate";

/**
 * Whether the workspace has Creatives: the sidebar entry, the Creatives pages, the survey-side creative UI
 * ("Opened by", the creatives listed in survey dialogs), and every API v3 and MCP operation on them.
 */
export const hasCreatives = (access: TCreativesAccess): boolean => access === "full";
