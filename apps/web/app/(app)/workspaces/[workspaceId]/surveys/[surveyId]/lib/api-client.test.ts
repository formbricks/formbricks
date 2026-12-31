import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse as json, routeFetch } from "@/modules/api/lib/hook-test-utils";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { getResponseFilterOptions, getResponseFilterValues } from "./api-client";

const SURVEY_ID = "clsrv11111111111111111111";
const OPTIONS = {
  tags: [{ id: "cltag1111111111111111111", name: "vip" }],
  attributeKeys: ["plan"],
  quotas: [],
  distributions: [],
};
const PATH = `GET /api/internal/response-filter-options?surveyId=${SURVEY_ID}`;

describe("survey responses API client", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("reads the filter options of the survey named in the query", async () => {
    routeFetch({ [PATH]: [json({ data: OPTIONS })] });

    await expect(getResponseFilterOptions(SURVEY_ID)).resolves.toEqual(OPTIONS);
  });

  test("a refused read throws a V3ApiError carrying the status", async () => {
    routeFetch({ [PATH]: [json({ status: 403, detail: "Forbidden", code: "forbidden" }, 403)] });

    const error = await getResponseFilterOptions(SURVEY_ID).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(V3ApiError);
    expect((error as V3ApiError).status).toBe(403);
  });

  test("reads one property's values, with the search when one is typed", async () => {
    const searched = { values: ["Germany"], hasMore: true };
    const unsearched = { values: ["Austria", "Germany"], hasMore: false };
    routeFetch({
      [`GET /api/internal/surveys/${SURVEY_ID}/responses/filter-values?property=meta.country&search=ger`]: [
        json({ data: searched }),
      ],
      [`GET /api/internal/surveys/${SURVEY_ID}/responses/filter-values?property=meta.country`]: [
        json({ data: unsearched }),
      ],
    });

    await expect(
      getResponseFilterValues(SURVEY_ID, { property: "meta.country", search: "ger" })
    ).resolves.toEqual(searched);
    await expect(
      getResponseFilterValues(SURVEY_ID, { property: "meta.country", search: "" })
    ).resolves.toEqual(unsearched);
  });
});
