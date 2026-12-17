import { responseFilter } from "./__mocks__/response.mock";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { buildVisibleSurveyWhere, visibleSurveySqlPredicate } from "@/lib/survey/visibility/predicate";
import { buildCommonFilterQuery, pickCommonFilter } from "@/modules/api/v2/management/lib/utils";
import { TGetResponsesFilter } from "@/modules/api/v2/management/responses/types/responses";
import { getResponsesCountWhereSql, getResponsesQuery } from "../utils";

vi.mock("@/modules/api/v2/management/lib/utils", () => ({
  pickCommonFilter: vi.fn(),
  buildCommonFilterQuery: vi.fn(),
}));

// Visibility off, so these cases see only the filters they set; the next describe turns it on.
const UNENFORCED = { enforced: false, kind: "apiKey" } as const;
const API_KEY = { enforced: true, kind: "apiKey" } as const;

describe("getResponsesQuery", () => {
  test("adds surveyId to where clause if provided", () => {
    const result = getResponsesQuery(
      ["env-id"],
      { surveyId: "survey123" } as TGetResponsesFilter,
      UNENFORCED
    );
    expect(result?.where?.surveyId).toBe("survey123");
  });

  test("adds contactId to where clause if provided", () => {
    const result = getResponsesQuery(
      ["env-id"],
      { contactId: "contact123" } as TGetResponsesFilter,
      UNENFORCED
    );
    expect(result?.where?.contactId).toBe("contact123");
  });

  test("calls pickCommonFilter & buildCommonFilterQuery with correct arguments", () => {
    vi.mocked(pickCommonFilter).mockReturnValueOnce({ someFilter: true } as unknown as ReturnType<
      typeof pickCommonFilter
    >);
    vi.mocked(buildCommonFilterQuery).mockReturnValueOnce({
      where: { combined: true } as Prisma.ResponseWhereInput,
    });

    const result = getResponsesQuery(["env-id"], { surveyId: "test" } as TGetResponsesFilter, UNENFORCED);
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

  test("scopes surveys by the reader's visibility rule", () => {
    const result = getResponsesQuery(["env-id"], undefined, API_KEY);

    expect(result.where?.survey).toEqual({
      workspaceId: { in: ["env-id"] },
      AND: [buildVisibleSurveyWhere(API_KEY)],
    });
  });
});

describe("getResponsesCountWhereSql", () => {
  const build = (params: Partial<TGetResponsesFilter>, workspaceIds = ["ws-1", "ws-2"]) => {
    const sql = getResponsesCountWhereSql(workspaceIds, { ...responseFilter, ...params }, API_KEY);
    return { text: sql.sql.replaceAll(/\s+/g, " "), values: sql.values };
  };

  test("scopes to the key's workspaces and the API key's visibility rule", () => {
    const { text, values } = build({});

    expect(text).toBe(
      `EXISTS (SELECT 1 FROM "Survey" s WHERE s."id" = r."surveyId" AND s."workspaceId" IN (?,?) AND ${visibleSurveySqlPredicate(API_KEY, "s").sql})`
    );
    expect(values).toEqual(["ws-1", "ws-2"]);
  });

  test("matches nothing when the key reaches no workspace", () => {
    expect(build({}, []).text).toBe("FALSE");
  });

  test("adds the survey, the contact and the date range on the chosen column", () => {
    const startDate = new Date("2026-01-01T00:00:00.000Z");
    const endDate = new Date("2026-02-01T00:00:00.000Z");

    const { text, values } = build({
      surveyId: "survey-1",
      contactId: "contact-1",
      filterDateField: "updatedAt",
      startDate,
      endDate,
    });

    expect(text).toContain(
      ` AND r."surveyId" = ? AND r."contactId" = ? AND r."updated_at" >= ? AND r."updated_at" <= ?`
    );
    expect(values.slice(-4)).toEqual(["survey-1", "contact-1", startDate, endDate]);
  });

  test("filters dates on created_at by default", () => {
    const startDate = new Date("2026-01-01T00:00:00.000Z");

    expect(build({ startDate }).text).toContain(` AND r."created_at" >= ?`);
  });

  test("refuses a date field outside the schema's enum instead of binding it", () => {
    expect(() => build({ startDate: new Date(), filterDateField: "constructor" as never })).toThrow(
      "Unknown filterDateField"
    );
  });

  // getResponsesQuery skips an empty id, so the count must too, or the two disagree.
  test("ignores an empty contactId, as the page query does", () => {
    expect(build({ contactId: "" }).text).not.toContain("contactId");
  });
});
