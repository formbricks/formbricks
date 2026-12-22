import { describe, expect, test } from "vitest";
import { buildDistributionListUrl } from "./api-client";

const query = (url: string) => new URL(url, "http://x").searchParams;

describe("buildDistributionListUrl", () => {
  test("leaves archived distributions out by default", () => {
    const url = buildDistributionListUrl({ surveyId: "s1", showArchived: false });

    expect(url.startsWith("/api/v3/surveys/s1/distributions?")).toBe(true);
    expect(query(url).getAll("filter[status][in]")).toEqual(["draft", "active", "paused"]);
  });

  test("asks for every status when archived ones are shown, and carries the cursor", () => {
    const params = query(buildDistributionListUrl({ surveyId: "s1", showArchived: true, cursor: "c2" }));

    expect(params.getAll("filter[status][in]")).toEqual([]);
    expect(params.get("cursor")).toBe("c2");
  });

  test("reads a smaller page when asked, as the copy dialog does", () => {
    expect(
      query(buildDistributionListUrl({ surveyId: "s1", showArchived: true, limit: 2 })).get("limit")
    ).toBe("2");
  });
});
