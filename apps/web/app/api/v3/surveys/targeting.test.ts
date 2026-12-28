import { EMPTY_FILTERS } from "./__mocks__/targeting-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { isNestedByAnotherSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import type { TV3SurveyTargetingFilters } from "./schemas";
import {
  V3SurveyTargetingChangedError,
  areV3SurveyTargetingFiltersEqual,
  assertV3OwnSegmentNotNestedElsewhere,
  resolveV3ContactsEntitlement,
  setV3SurveySegmentFilters,
} from "./targeting";

type ResolvedOrganization = Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>;

describe("resolveV3ContactsEntitlement", () => {
  test("uses the supplied organizationId without a workspace lookup", async () => {
    vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(true);

    const result = await resolveV3ContactsEntitlement("ws_1", "org_1");

    expect(result).toEqual({ resolvedOrganizationId: "org_1", isContactsEnabled: true });
    expect(getOrganizationByWorkspaceId).not.toHaveBeenCalled();
    expect(getIsContactsEnabled).toHaveBeenCalledWith("org_1");
  });

  test("resolves the organization from the workspace when no id is supplied", async () => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce({
      id: "org_2",
    } as unknown as ResolvedOrganization);
    vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);

    const result = await resolveV3ContactsEntitlement("ws_2");

    expect(getOrganizationByWorkspaceId).toHaveBeenCalledWith("ws_2");
    expect(getIsContactsEnabled).toHaveBeenCalledWith("org_2");
    expect(result).toEqual({ resolvedOrganizationId: "org_2", isContactsEnabled: false });
  });

  test("returns a null org and disabled flag when the workspace has no organization", async () => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(null);

    const result = await resolveV3ContactsEntitlement("ws_3");

    expect(result).toEqual({ resolvedOrganizationId: null, isContactsEnabled: false });
    expect(getIsContactsEnabled).not.toHaveBeenCalled();
  });
});

describe("areV3SurveyTargetingFiltersEqual", () => {
  test("treats null/undefined and an empty array as equal", () => {
    expect(areV3SurveyTargetingFiltersEqual(null, [])).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual(undefined, [])).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual([], null)).toBe(true);
  });

  test("compares arrays positionally", () => {
    const filters = [{ id: "1", connector: null }];
    expect(areV3SurveyTargetingFiltersEqual(filters, [{ id: "1", connector: null }])).toBe(true);
    expect(
      areV3SurveyTargetingFiltersEqual(filters, [
        { id: "1", connector: null },
        { id: "2", connector: "and" },
      ])
    ).toBe(false);
    expect(areV3SurveyTargetingFiltersEqual(filters, [{ id: "2", connector: null }])).toBe(false);
  });

  test("compares object keys order-independently", () => {
    expect(areV3SurveyTargetingFiltersEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    // different key count
    expect(areV3SurveyTargetingFiltersEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    // same key count, different key name (exercises the Object.hasOwn guard)
    expect(areV3SurveyTargetingFiltersEqual({ a: 1, b: 2 }, { a: 1, c: 2 })).toBe(false);
  });

  test("recurses into nested filter structures", () => {
    const left = [{ resource: { root: { type: "attribute", contactAttributeKey: "email" } } }];
    const reordered = [{ resource: { root: { contactAttributeKey: "email", type: "attribute" } } }];
    const changed = [{ resource: { root: { type: "attribute", contactAttributeKey: "plan" } } }];

    expect(areV3SurveyTargetingFiltersEqual(left, reordered)).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual(left, changed)).toBe(false);
  });

  test("handles primitives and type mismatches", () => {
    expect(areV3SurveyTargetingFiltersEqual("same", "same")).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual(1, 2)).toBe(false);
    expect(areV3SurveyTargetingFiltersEqual({ a: 1 }, [1])).toBe(false);
    expect(areV3SurveyTargetingFiltersEqual([1], { a: 1 })).toBe(false);
  });
});

describe("assertV3OwnSegmentNotNestedElsewhere (ENG-7269)", () => {
  test("refuses at targeting.filters when another segment nests the survey's segment", async () => {
    vi.mocked(isNestedByAnotherSegment).mockResolvedValueOnce(true);

    await expect(assertV3OwnSegmentNotNestedElsewhere("seg_1")).rejects.toMatchObject({
      invalidParams: [
        { name: "targeting.filters", reason: expect.stringContaining("used inside another segment") },
      ],
    });
  });

  test("passes when nothing nests it", async () => {
    vi.mocked(isNestedByAnotherSegment).mockResolvedValueOnce(false);

    await expect(assertV3OwnSegmentNotNestedElsewhere("seg_1")).resolves.toBeUndefined();
  });
});

describe("setV3SurveySegmentFilters", () => {
  const STORED = [{ id: "stored" }] as unknown as TV3SurveyTargetingFilters;
  const write = (segmentId: string) => ({
    segmentId,
    ownerSurveyId: "survey_1",
    workspaceId: "ws_1",
    filters: EMPTY_FILTERS,
    storedFilters: STORED,
  });
  const guardedWhere = (id: string) => ({
    id,
    workspaceId: "ws_1",
    isPrivate: true,
    surveys: { some: { id: "survey_1" }, every: { id: "survey_1" } },
    filters: { equals: STORED },
  });
  const notFound = () =>
    new Prisma.PrismaClientKnownRequestError("No record found", { code: "P2025", clientVersion: "test" });

  test("writes only the survey's own private segment of its workspace, while its stored filters hold (ENG-7269)", async () => {
    await setV3SurveySegmentFilters(write("seg_1"));

    expect(prisma.segment.update).toHaveBeenCalledWith({
      where: guardedWhere("seg_1"),
      data: { filters: EMPTY_FILTERS },
    });
  });

  test("writes through a provided transaction client instead of the shared prisma client", async () => {
    const tx = { segment: { update: vi.fn(), findFirst: vi.fn() } };

    await setV3SurveySegmentFilters(write("seg_2"), tx as unknown as Prisma.TransactionClient);

    expect(tx.segment.update).toHaveBeenCalledWith({
      where: guardedWhere("seg_2"),
      data: { filters: EMPTY_FILTERS },
    });
    expect(prisma.segment.update).not.toHaveBeenCalled();
  });

  test("answers a guard miss (filters changed, survey moved, or segment shared since the read) with V3SurveyTargetingChangedError: a re-read and retry rewrites or detaches (ENG-7746)", async () => {
    vi.mocked(prisma.segment.update).mockRejectedValueOnce(notFound());

    await expect(setV3SurveySegmentFilters(write("seg_3"))).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
    // No follow-up read to tell the cases apart: the re-read does.
    expect(prisma.segment.findFirst).not.toHaveBeenCalled();
  });

  test("maps other known Prisma errors to a DatabaseError", async () => {
    vi.mocked(prisma.segment.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("segment update failed", {
        code: "P2002",
        clientVersion: "test",
      })
    );

    await expect(setV3SurveySegmentFilters(write("seg_3"))).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors unchanged", async () => {
    const unexpected = new Error("connection lost");
    vi.mocked(prisma.segment.update).mockRejectedValueOnce(unexpected);

    await expect(setV3SurveySegmentFilters(write("seg_4"))).rejects.toBe(unexpected);
  });
});
