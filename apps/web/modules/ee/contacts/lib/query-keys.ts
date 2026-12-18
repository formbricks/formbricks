import type { TCreatedAtOrder } from "@/lib/utils/created-at-keyset";

/** TanStack Query keys for the Contacts area's client-fetched data. */
export const contactQueryKeys = {
  all: ["contacts"] as const,
  /** The workspace names the page and the directory scopes the read: both, or a relink reuses a page. */
  contactList: (
    workspaceId: string,
    contactDirectoryId: string,
    params: readonly (readonly [string, string])[] | null
  ) => [...contactQueryKeys.all, "list", workspaceId, contactDirectoryId, params] as const,
  /** A directory's attribute keys as one workspace sees them: the request names both. */
  attributeKeyList: (
    workspaceId: string,
    contactDirectoryId: string,
    params: readonly (readonly [string, string])[] | null
  ) => [...contactQueryKeys.all, "attribute-keys", workspaceId, contactDirectoryId, params] as const,
  segmentList: (
    workspaceId: string,
    contactDirectoryId: string,
    params: readonly (readonly [string, string])[] | null
  ) => [...contactQueryKeys.all, "segments", workspaceId, contactDirectoryId, params] as const,
  /**
   * One segment as the edit modal opens it from the workspace. Under the workspace's segment keys, so the
   * invalidation that follows a segment change reaches it.
   */
  segmentDetail: (workspaceId: string, segmentId: string) =>
    [...contactQueryKeys.all, "segments", workspaceId, "detail", segmentId] as const,
  /** The values an attribute has, for the segment editor's value picker. */
  attributeKeyValues: (contactAttributeKeyId: string, workspaceId: string) =>
    [...contactQueryKeys.all, "attribute-key-values", contactAttributeKeyId, workspaceId] as const,
  /** A contact's activity timeline as one workspace sees it, both orders (ENG-7962). */
  activity: (workspaceId: string, contactId: string) =>
    [...contactQueryKeys.all, "activity", workspaceId, contactId] as const,
  /** The timeline's pages from one end: newest (`desc`) or oldest (`asc`) first. */
  activityPages: (workspaceId: string, contactId: string, order: TCreatedAtOrder) =>
    [...contactQueryKeys.activity(workspaceId, contactId), order] as const,
  /** The surveys a segment's survey-interaction filter can name, for the segment editor's picker. */
  segmentFilterSurveys: (workspaceId: string, surveyIds: readonly string[] = []) =>
    [...contactQueryKeys.all, "segment-filter-surveys", workspaceId, surveyIds] as const,
};
