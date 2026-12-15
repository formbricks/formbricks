import { describe, expect, test } from "vitest";
import { contactQueryKeys } from "./query-keys";

describe("contactQueryKeys", () => {
  const params = [["filter[email][contains]", "acme"]] as const;

  test("every list key sits under the area root, so one invalidation reaches them all", () => {
    for (const key of [
      contactQueryKeys.contactList("ws_1", "dir_1", params),
      contactQueryKeys.attributeKeyList("ws_1", "dir_1", params),
      contactQueryKeys.segmentList("ws_1", "dir_1", null),
      contactQueryKeys.attributeKeyValues("key_1", "ws_1"),
      contactQueryKeys.segmentFilterSurveys("ws_1"),
    ]) {
      expect(key.slice(0, contactQueryKeys.all.length)).toEqual(contactQueryKeys.all);
    }
  });

  test("lists of different kinds, workspaces, directories or filters never share a key", () => {
    const keys = [
      contactQueryKeys.contactList("ws_1", "dir_1", params),
      contactQueryKeys.contactList("ws_2", "dir_1", params),
      contactQueryKeys.contactList("ws_1", "dir_1", null),
      // A workspace relinked to another directory is a different page, even with the same filters.
      contactQueryKeys.contactList("ws_1", "dir_2", params),
      contactQueryKeys.attributeKeyList("ws_1", "dir_1", params),
      contactQueryKeys.attributeKeyList("ws_1", "dir_2", params),
      contactQueryKeys.segmentList("ws_1", "dir_1", params),
      contactQueryKeys.segmentList("ws_1", "dir_2", params),
      contactQueryKeys.attributeKeyValues("ws_1", "ws_1"),
      contactQueryKeys.attributeKeyValues("ws_1", "ws_2"),
      contactQueryKeys.segmentFilterSurveys("ws_1"),
    ].map((key) => JSON.stringify(key));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
