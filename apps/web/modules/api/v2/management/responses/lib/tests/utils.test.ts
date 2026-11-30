import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { buildCommonFilterQuery, pickCommonFilter } from "@/modules/api/v2/management/lib/utils";
import {
  TGetResponsesFilter,
  ZGetResponsesFilter,
} from "@/modules/api/v2/management/responses/types/responses";
import { getResponsesQuery } from "../utils";

vi.mock("@/modules/api/v2/management/lib/utils", () => ({
  pickCommonFilter: vi.fn(),
  buildCommonFilterQuery: vi.fn(),
}));

describe("getResponsesQuery", () => {
  test("adds surveyId to where clause if provided", () => {
    const result = getResponsesQuery(["env-id"], { surveyId: "survey123" } as TGetResponsesFilter);
    expect(result?.where?.surveyId).toBe("survey123");
  });

  test("adds contactId to where clause if provided", () => {
    const result = getResponsesQuery(["env-id"], { contactId: "contact123" } as TGetResponsesFilter);
    expect(result?.where?.contactId).toBe("contact123");
  });

  test("calls pickCommonFilter & buildCommonFilterQuery with correct arguments", () => {
    vi.mocked(pickCommonFilter).mockReturnValueOnce({ someFilter: true } as unknown as ReturnType<
      typeof pickCommonFilter
    >);
    vi.mocked(buildCommonFilterQuery).mockReturnValueOnce({
      where: { combined: true } as Prisma.ResponseWhereInput,
    });

    const result = getResponsesQuery(["env-id"], { surveyId: "test" } as TGetResponsesFilter);
    expect(pickCommonFilter).toHaveBeenCalledWith({ surveyId: "test" });
    expect(buildCommonFilterQuery).toHaveBeenCalledWith(
      expect.objectContaining<Prisma.ResponseFindManyArgs>({
        where: {
          survey: { workspaceId: { in: ["env-id"] } },
          surveyId: "test",
        },
      }),
      { someFilter: true }
    );
    expect(result).toEqual({ where: { combined: true } });
  });

  test.each(["asc", "desc"] as const)("breaks sort ties by id in the same direction (%s)", async (order) => {
    const actual = await vi.importActual<typeof import("@/modules/api/v2/management/lib/utils")>(
      "@/modules/api/v2/management/lib/utils"
    );
    vi.mocked(pickCommonFilter).mockImplementationOnce(actual.pickCommonFilter);
    vi.mocked(buildCommonFilterQuery).mockImplementationOnce(actual.buildCommonFilterQuery);

    const result = getResponsesQuery(["env-id"], {
      limit: 10,
      skip: 0,
      sortBy: "updatedAt",
      order,
    } as TGetResponsesFilter);

    expect(result.orderBy).toEqual([{ updatedAt: order }, { id: order }]);
  });
});

describe("ZGetResponsesFilter", () => {
  test("defaults to a capped count", () => {
    expect(ZGetResponsesFilter.parse({}).precision).toBe("capped");
  });

  // `contactId=` parses to "", which the query builder ignores, so it must not count as an anchor.
  test.each([{}, { contactId: "" }])("refuses an exact count that is not anchored (%o)", (anchor) => {
    const result = ZGetResponsesFilter.safeParse({ precision: "exact", ...anchor });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["precision"],
        message: "precision=exact requires surveyId or contactId",
      }),
    ]);
  });

  test.each([{ surveyId: "clbk1234567890123456789013" }, { contactId: "contact123" }])(
    "accepts an exact count anchored by %o",
    (anchor) => {
      expect(ZGetResponsesFilter.safeParse({ precision: "exact", ...anchor }).success).toBe(true);
    }
  );
});
