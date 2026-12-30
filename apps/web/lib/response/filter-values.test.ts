import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { RESERVED_FIELD_CATALOG, projectReservedValues } from "@formbricks/types/embedded-data-resolver";
import { TSurvey } from "@formbricks/types/surveys/types";
import {
  getReservedMetaPath,
  getResponseContactAttributeKeys,
  getResponseFilterValues,
  resolveFilterValueProperty,
} from "./filter-values";
import { getReservedFilterValueEntries } from "./utils";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

const survey = {
  id: "survey_1",
  name: "Filter values",
  blocks: [],
  questions: [],
  type: "link",
  status: "inProgress",
  workspaceId: "ws_1",
  createdBy: "u_1",
  createdAt: new Date(),
  updatedAt: new Date(),
  isCaptureIpEnabled: true,
  hiddenFields: { enabled: true, fieldIds: ["campaign"] },
  variables: [
    { id: "var_plan", name: "plan_name", type: "text" as const, value: "" },
    { id: "var_points", name: "points", type: "number" as const, value: 0 },
  ],
};
const asRead = (over: Partial<TSurvey> = {}): TSurvey =>
  ({
    ...survey,
    ...over,
    embeddedFields: embeddedFieldsFromLegacyInput({ ...survey, ...over }),
  }) as unknown as TSurvey;

/** jsonb `value::text` as Postgres renders it. */
const rows = (...values: unknown[]) => values.map((value) => ({ value: JSON.stringify(value) }));

/** The SQL text and parameters of the last `$queryRaw` call. */
const lastQuery = () => {
  const [strings, ...params] = vi.mocked(prisma.$queryRaw).mock.calls.at(-1) as unknown as [
    TemplateStringsArray,
    ...unknown[],
  ];
  const query = Prisma.sql(strings, ...params);
  return { sql: query.sql, params: JSON.stringify(query.values) };
};

const resolve = (propertyId: string, over: Partial<TSurvey> = {}) => {
  const property = resolveFilterValueProperty(asRead(over), propertyId);
  if (!property) throw new Error(`${propertyId} did not resolve`);
  return property;
};

beforeEach(() => {
  vi.mocked(prisma.$queryRaw).mockReset();
});

describe("resolveFilterValueProperty", () => {
  test.each([
    ["attribute.email", "contactAttributes"],
    ["hiddenField.campaign", "data"],
    ["variable.var_plan", "variables"],
    ["meta.country", "meta"],
    ["meta.browser", "meta"],
  ])("%s lists seen values from %s", (propertyId, column) => {
    expect(resolve(propertyId).source.column).toBe(column);
  });

  test.each([
    ["a number variable", "variable.var_points"],
    ["a field the survey does not declare", "hiddenField.unknown"],
    ["a number reserved field", "meta.durationSeconds"],
    ["the invite ID, typed text with no list (ADR 0079)", "meta.inviteId"],
    ["a reserved name that is not a filter entry", "meta.responseId"],
    ["a fixed-list property", "status"],
    ["a question", "question.q1"],
    ["an unknown kind", "tag.vip"],
    ["a kind without a key", "attribute."],
    ["a key without a kind", ".email"],
  ])("%s lists nothing", (_name, propertyId) => {
    expect(resolveFilterValueProperty(asRead(), propertyId)).toBeNull();
  });

  test("follows the survey's gates: an anonymized survey offers no country, no IP capture no IP address", () => {
    expect(
      resolveFilterValueProperty(asRead({ isAnonymizeResponsesEnabled: true }), "meta.country")
    ).toBeNull();
    expect(resolveFilterValueProperty(asRead({ isCaptureIpEnabled: false }), "meta.ipAddress")).toBeNull();
    expect(resolveFilterValueProperty(asRead(), "meta.ipAddress")).not.toBeNull();
  });

  test("URL-valued reserved fields are cut at the query in SQL; others are not", () => {
    expect(resolve("meta.url").cutUrlQuery).toBe(true);
    expect(resolve("meta.pageReferrer").cutUrlQuery).toBe(true);
    expect(resolve("meta.country").cutUrlQuery).toBe(false);
  });

  test("shows a value as the filter does: redacted URLs, text numbers, no empties", () => {
    expect(resolve("meta.url").display("https://x.test/p?email=leak@x.test#t")).toBe("https://x.test/p");
    expect(resolve("hiddenField.campaign").display(5)).toBe("5");
    expect(resolve("attribute.plan").display(true)).toBe("true");
    expect(resolve("variable.var_plan").display(5)).toBeNull();
  });
});

describe("reserved meta paths (guard)", () => {
  // The database reads a reserved entry at the path `getReservedMetaPath` names; the catalog's accessor
  // is code. Every entry that lists seen values must read exactly that path, or the list would show the
  // values of another field. A new entry reading elsewhere turns this red.
  test("every entry that lists seen values reads the path the SQL reads", () => {
    const everyGateOpen = asRead({ isCaptureIpEnabled: true });
    const entries = getReservedFilterValueEntries(everyGateOpen);
    expect(entries.length).toBeGreaterThan(10);

    for (const entry of entries) {
      const path = getReservedMetaPath(entry.name);
      const meta = path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), "sentinel");
      const projected = projectReservedValues([entry], {
        id: "",
        surveyId: "s",
        createdAt: new Date(0),
        updatedAt: new Date(0),
        finished: false,
        language: null,
        data: {},
        variables: {},
        ttc: {},
        meta: meta as never,
      });
      expect(projected[entry.name], entry.name).toBe("sentinel");
    }
  });

  test("the overrides name catalog entries", () => {
    const names = new Set(RESERVED_FIELD_CATALOG.map((entry) => entry.name));
    for (const name of ["browser", "os", "deviceType"]) expect(names.has(name)).toBe(true);
    expect(getReservedMetaPath("deviceType")).toEqual(["userAgent", "device"]);
    expect(getReservedMetaPath("country")).toEqual(["country"]);
  });
});

describe("getResponseFilterValues", () => {
  test("asks for one more row than the limit and says there are more when it comes back", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue(rows("a", "b", "c"));

    const page = await getResponseFilterValues("survey_1", resolve("meta.country"), { limit: 2 });

    expect(page).toEqual({ values: ["a", "b"], hasMore: true });
    expect(lastQuery().params).toContain("3");
  });

  test("a page the limit holds has no more", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue(rows("a", "b"));

    await expect(getResponseFilterValues("survey_1", resolve("meta.country"), { limit: 2 })).resolves.toEqual(
      {
        values: ["a", "b"],
        hasMore: false,
      }
    );
  });

  test("reads one property's key, scoped to the survey, with the search escaped", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    await getResponseFilterValues("survey_1", resolve("hiddenField.campaign"), { search: " 50%  " });
    const { sql, params } = lastQuery();

    expect(sql).toContain(`"surveyId" =`);
    expect(sql).toContain("ILIKE");
    expect(params).toContain("survey_1");
    expect(params).toContain("campaign");
    expect(params).toContain(String.raw`%50\\%%`);
  });

  test("no search adds no ILIKE", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);

    await getResponseFilterValues("survey_1", resolve("meta.country"));

    expect(lastQuery().sql).not.toContain("ILIKE");
  });

  test("a nested reserved field reads its path, a URL field cuts its query in SQL", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    await getResponseFilterValues("survey_1", resolve("meta.browser"));
    expect(lastQuery().params).toContain(JSON.stringify(["userAgent", "browser"]));
    expect(lastQuery().sql).not.toContain("substring");

    await getResponseFilterValues("survey_1", resolve("meta.url"));
    expect(lastQuery().sql).toContain("substring");
  });

  test("values that show the same collapse into one", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue(rows(5, "5", "x"));

    const hidden = await getResponseFilterValues("survey_1", resolve("hiddenField.campaign"));
    expect(hidden.values).toEqual(["5", "x"]);

    vi.mocked(prisma.$queryRaw).mockResolvedValue(rows("https://x.test/p?", "https://x.test/p"));
    const url = await getResponseFilterValues("survey_1", resolve("meta.url"));
    expect(url.values).toEqual(["https://x.test/p"]);
  });
});

describe("getResponseContactAttributeKeys", () => {
  test("returns the keys, scoped to the survey", async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ key: "email" }, { key: "plan" }]);

    await expect(getResponseContactAttributeKeys("survey_1")).resolves.toEqual(["email", "plan"]);
    expect(lastQuery().params).toContain("survey_1");
  });
});
