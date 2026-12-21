import { describe, expect, test, vi } from "vitest";
import { getApiData } from "@/modules/api/lib/internal-api-client";
import {
  DESTINATION_SURVEY_PAGE_SIZE,
  buildDestinationSurveySearchQuery,
  destinationSurveyBrandKitQuery,
  destinationSurveyKeys,
  toDestinationSurveyOption,
  toLanguageCheckLanguages,
} from "./destination-survey-api";

vi.mock("@/modules/api/lib/internal-api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/api/lib/internal-api-client")>()),
  getApiData: vi.fn(),
}));

const workspaceId = "clseedworkspace000000000";

describe("buildDestinationSurveySearchQuery", () => {
  test("asks only for running surveys that can be a Destination, the most relevant first", () => {
    const query = buildDestinationSurveySearchQuery(workspaceId, "");

    expect(Object.fromEntries(query)).toEqual({
      workspaceId,
      limit: String(DESTINATION_SURVEY_PAGE_SIZE),
      includeTotalCount: "false",
      "filter[type][in]": "app,link",
      "filter[status][in]": "inProgress",
      "filter[singleUse][eq]": "false",
      "filter[pinProtected][eq]": "false",
      sortBy: "relevance",
    });
  });

  test("searches by name only when there is a search", () => {
    expect(buildDestinationSurveySearchQuery(workspaceId, "plan").get("filter[name][contains]")).toBe("plan");
    // A Pop-up's Survey item lists Intercept surveys only.
    expect(buildDestinationSurveySearchQuery(workspaceId, "", ["app"]).get("filter[type][in]")).toBe("app");
    expect(buildDestinationSurveySearchQuery(workspaceId, "").has("filter[name][contains]")).toBe(false);
  });
});

describe("toDestinationSurveyOption", () => {
  test("keeps what the picker and its warnings read from a list item", () => {
    const item = {
      id: "survey-1",
      name: "Site feedback",
      type: "app" as const,
      status: "paused" as const,
      visibility: "restricted" as const,
      responseCount: 12,
    };

    expect(toDestinationSurveyOption(item)).toEqual({
      id: "survey-1",
      name: "Site feedback",
      type: "app",
      status: "paused",
      visibility: "restricted",
    });
  });
});

describe("toLanguageCheckLanguages", () => {
  test("reads a translated survey's languages as the language check matches them", () => {
    expect(
      toLanguageCheckLanguages([
        { code: "de-DE", default: true, enabled: true },
        { code: "fr-FR", default: false, enabled: false, alias: "fr" },
      ])
    ).toEqual([
      { default: true, enabled: true, language: { code: "de-DE", alias: null } },
      { default: false, enabled: false, language: { code: "fr-FR", alias: "fr" } },
    ]);
  });

  test("reads the API's stand-in for an untranslated survey as unknown", () => {
    expect(toLanguageCheckLanguages([{ code: "en-US", default: true, enabled: true }])).toBeUndefined();
  });

  test("keeps a single language other than the stand-in", () => {
    expect(toLanguageCheckLanguages([{ code: "fr-FR", default: true, enabled: true }])).toEqual([
      { default: true, enabled: true, language: { code: "fr-FR", alias: null } },
    ]);
  });
});

describe("destinationSurveyBrandKitQuery", () => {
  test("reads the survey's kit look live, under the survey's own key", async () => {
    const look = { id: "kit-1", styling: {}, logo: null, logoPlacement: "topLeft" };
    vi.mocked(getApiData).mockResolvedValue(look);
    const query = destinationSurveyBrandKitQuery("survey/1");
    const signal = new AbortController().signal;

    expect(query.queryKey).toEqual(["creatives", "destinationSurveys", "brandKit", "survey/1"]);
    expect(query.queryKey).toEqual(destinationSurveyKeys.brandKit("survey/1"));
    expect(await query.queryFn?.({ signal } as never)).toBe(look);
    expect(getApiData).toHaveBeenCalledWith("/api/internal/surveys/survey%2F1/brand-kit", { signal });
  });
});
