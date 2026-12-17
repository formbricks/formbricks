import { beforeEach, describe, expect, test, vi } from "vitest";
import { TGetContactAttributeKeysFilter } from "@/modules/ee/contacts/api/v2/management/contact-attribute-keys/types/contact-attribute-keys";
import { getContactAttributeKeysQuery } from "../utils";

describe("getContactAttributeKeysQuery", () => {
  const baseParams: TGetContactAttributeKeysFilter = {
    limit: 10,
    skip: 0,
    order: "asc",
    sortBy: "createdAt",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("scopes the query to the given contact directories when no params are provided", () => {
    const directoryIds = ["dir-1", "dir-2"];
    const result = getContactAttributeKeysQuery(directoryIds);

    expect(result).toEqual({
      where: {
        directoryId: { in: directoryIds },
      },
    });
  });

  test("applies common filters when provided", () => {
    const directoryIds = ["dir-1", "dir-2"];
    const params: TGetContactAttributeKeysFilter = {
      ...baseParams,
    };
    const result = getContactAttributeKeysQuery(directoryIds, params);

    expect(result).toEqual({
      where: {
        directoryId: { in: directoryIds },
      },
      take: 10,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  });

  test("applies date filters when provided", () => {
    const directoryIds = ["dir-1", "dir-2"];
    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-12-31");

    const params: TGetContactAttributeKeysFilter = {
      ...baseParams,
      startDate,
      endDate,
    };
    const result = getContactAttributeKeysQuery(directoryIds, params);

    expect(result).toEqual({
      where: {
        directoryId: { in: directoryIds },
        createdAt: {
          gte: startDate,
          lte: endDate,
        },
      },
      take: 10,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  });

  test("handles multiple filter parameters correctly", () => {
    const directoryIds = ["dir-1", "dir-2"];
    const params: TGetContactAttributeKeysFilter = {
      limit: 5,
      skip: 10,
      sortBy: "updatedAt",
      order: "asc",
    };
    const result = getContactAttributeKeysQuery(directoryIds, params);

    expect(result).toEqual({
      where: {
        directoryId: { in: directoryIds },
      },
      take: 5,
      skip: 10,
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    });
  });
});
