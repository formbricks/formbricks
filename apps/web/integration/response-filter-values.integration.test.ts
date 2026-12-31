import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { resetDb } from "@/integration/reset-db";
import {
  type TFilterValueProperty,
  getResponseContactAttributeKeys,
  getResponseFilterValues,
  resolveFilterValueProperty,
} from "@/lib/response/filter-values";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";

/**
 * One filter property's seen values against real Postgres (ENG-6706).
 *
 * The unit suite mocks `$queryRaw`, so it can only check what is asked. Whether the jsonb SQL (the `->`
 * and `#>` reads, the URL cut, `ILIKE` with escaping, `DISTINCT … LIMIT`) returns one property's values,
 * bounded, is something only Postgres answers.
 */

const BLOCKS = [
  {
    id: "clbk1234567890123456789013",
    name: "Main Block",
    elements: [
      {
        id: "q1",
        type: "openText",
        headline: { default: "What should we improve?" },
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

/** A survey with an ingested text field `campaign` and a text variable `plan`, capturing IP addresses. */
const seedSurvey = async (name: string): Promise<TSurvey> => {
  const organization = await prisma.organization.create({ data: { name: `${name} Org` } });
  const workspace = await prisma.workspace.create({
    data: { name: `${name} Workspace`, organizationId: organization.id },
  });
  const survey = await prisma.survey.create({
    data: {
      name,
      type: "link",
      status: "inProgress",
      workspaceId: workspace.id,
      blocks: BLOCKS,
      isCaptureIpEnabled: true,
    },
    select: { id: true },
  });
  const fields = [
    { name: "Campaign", source: "ingested", dataType: "string", storageKey: "campaign" },
    { name: "Plan", source: "computed", dataType: "string", storageKey: "plan" },
  ] as const;
  for (const [order, { storageKey, ...field }] of fields.entries()) {
    const row = await prisma.embeddedData.create({
      data: { ...field, workspaceId: workspace.id, surveyId: survey.id },
    });
    await prisma.surveyEmbeddedData.create({
      data: { workspaceId: workspace.id, surveyId: survey.id, embeddedDataId: row.id, storageKey, order },
    });
  }

  const row = await prisma.survey.findUniqueOrThrow({ where: { id: survey.id }, select: selectSurvey });
  return transformPrismaSurvey(row);
};

type TResponseSeed = Partial<
  Pick<Prisma.ResponseCreateInput, "meta" | "data" | "variables" | "contactAttributes">
>;

const seedResponses = (survey: TSurvey, responses: TResponseSeed[]) =>
  prisma.response.createMany({
    data: responses.map((response) => ({ surveyId: survey.id, finished: true, ...response })),
  });

const property = (survey: TSurvey, propertyId: string): TFilterValueProperty => {
  const resolved = resolveFilterValueProperty(survey, propertyId);
  if (!resolved) throw new Error(`${propertyId} did not resolve`);
  return resolved;
};

beforeEach(async () => {
  await resetDb();
});

describe("getResponseFilterValues (real Postgres)", () => {
  test("a high-cardinality property returns at most the limit, and none of another property's values", async () => {
    const survey = await seedSurvey("High cardinality");
    // 300 responses, each with its own IP address, and a second, unrelated property on every one.
    await seedResponses(
      survey,
      Array.from({ length: 300 }, (_, i) => ({
        meta: { ipAddress: `10.0.${Math.floor(i / 256)}.${i % 256}`, country: i % 2 ? "DE" : "PT" },
      }))
    );
    const queryRaw = vi.spyOn(prisma, "$queryRaw");

    const page = await getResponseFilterValues(survey.id, property(survey, "meta.ipAddress"), { limit: 25 });

    expect(page.values).toHaveLength(25);
    expect(page.hasMore).toBe(true);
    expect(page.values.every((value) => value.startsWith("10.0."))).toBe(true);
    // One query, for this property alone: the country values are never read.
    expect(queryRaw).toHaveBeenCalledTimes(1);
    // Ordered by text in the database's collation, so a page is the same on every open.
    const again = await getResponseFilterValues(survey.id, property(survey, "meta.ipAddress"), { limit: 25 });
    expect(again.values).toEqual(page.values);
    expect(page.values).not.toContain("DE");
    expect(page.values).not.toContain("PT");
    queryRaw.mockRestore();
  });

  test("the whole list fits the limit: no more", async () => {
    const survey = await seedSurvey("Small");
    await seedResponses(survey, [
      { meta: { country: "DE" } },
      { meta: { country: "DE" } },
      { meta: { country: "PT" } },
    ]);

    await expect(getResponseFilterValues(survey.id, property(survey, "meta.country"))).resolves.toEqual({
      values: ["DE", "PT"],
      hasMore: false,
    });
  });

  test("search matches case-insensitively, anywhere in the value, and means % and _ literally", async () => {
    const survey = await seedSurvey("Search");
    await seedResponses(survey, [
      { data: { campaign: "Spring Sale" } },
      { data: { campaign: "spring_2026" } },
      { data: { campaign: "springX2026" } },
      { data: { campaign: "50% off" } },
      { data: { campaign: "500 off" } },
      { data: { campaign: "summer" } },
    ]);
    const campaign = property(survey, "hiddenField.campaign");

    // Order follows the database's collation; which values match is what this checks.
    const spring = await getResponseFilterValues(survey.id, campaign, { search: "SPRING" });
    expect(new Set(spring.values)).toEqual(new Set(["Spring Sale", "spring_2026", "springX2026"]));
    expect((await getResponseFilterValues(survey.id, campaign, { search: "g_2" })).values).toEqual([
      "spring_2026",
    ]);
    expect((await getResponseFilterValues(survey.id, campaign, { search: "0%" })).values).toEqual([
      "50% off",
    ]);
  });

  test("each kind reads its own place: attributes, hidden fields, variables and nested meta", async () => {
    const survey = await seedSurvey("Kinds");
    await seedResponses(survey, [
      {
        meta: { userAgent: { browser: "Chrome", os: "Mac OS", device: "desktop" } },
        data: { campaign: 7, q1: "a private answer" },
        variables: { plan: "gold" },
        contactAttributes: { email: "a@x.test", plan: "pro" },
      },
      {
        meta: { userAgent: { browser: "Firefox" } },
        data: { campaign: "" },
        variables: { plan: 5 },
        contactAttributes: { email: null, plan: "free" },
      },
    ]);

    const values = async (propertyId: string) =>
      (await getResponseFilterValues(survey.id, property(survey, propertyId))).values;

    expect(await values("attribute.plan")).toEqual(["free", "pro"]);
    // A jsonb null is not a value.
    expect(await values("attribute.email")).toEqual(["a@x.test"]);
    // A number stored in a text field shows as text; an empty one is not offered.
    expect(await values("hiddenField.campaign")).toEqual(["7"]);
    // Variables list only text.
    expect(await values("variable.plan")).toEqual(["gold"]);
    expect(await values("meta.browser")).toEqual(["Chrome", "Firefox"]);
    expect(await values("meta.deviceType")).toEqual(["desktop"]);
  });

  test("URL fields drop the query and fragment before a value or a search sees them", async () => {
    const survey = await seedSurvey("URLs");
    await seedResponses(survey, [
      { meta: { url: "https://app.test/s/abc?suToken=secret-1#frag" } },
      { meta: { url: "https://app.test/s/abc?suToken=secret-2" } },
      { meta: { url: "https://app.test/other#only-hash" } },
      { meta: { url: "https://user:hunter2@creds.test/path" } },
      // A raw "@" in the password: the credentials still end at the last "@" before the host.
      { meta: { url: "https://user:pa@ss@other-creds.test/x" } },
      // Leading blanks, which a URL parser drops: the credentials still go.
      { meta: { url: " https://user:spacepw@spaced.test/y" } },
      // For http(s) a backslash ends the host as "/" does: an "@" after one is path, and credentials before one go.
      { meta: { url: "https://bs.test\\@other.test/path" } },
      { meta: { url: "https://user:bspw@bt.test\\p" } },
      { meta: { pageReferrer: "https://ref.test/landing?email=a@x.test" } },
    ]);

    const url = await getResponseFilterValues(survey.id, property(survey, "meta.url"));
    expect(url).toEqual({
      values: [
        "https://app.test/other",
        "https://app.test/s/abc",
        "https://bs.test/@other.test/path",
        "https://bt.test/p",
        // Hosts that sort the same under any collation.
        "https://creds.test/path",
        "https://other-creds.test/x",
        "https://spaced.test/y",
      ],
      hasMore: false,
    });

    for (const hidden of ["secret", "hunter2", "ss@", "spacepw", "bspw"]) {
      const searched = await getResponseFilterValues(survey.id, property(survey, "meta.url"), {
        search: hidden,
      });
      expect(searched.values).toEqual([]);
    }

    const referrer = await getResponseFilterValues(survey.id, property(survey, "meta.pageReferrer"));
    expect(referrer.values).toEqual(["https://ref.test/landing"]);
  });

  test.each([
    ["https:user:noslashpw@ns.test/q", "https://ns.test/q", "noslashpw"],
    ["wss:user:wsspw@ws.test/q", "wss://ws.test/q", "wsspw"],
    ["ftp://ftppw@a.test\\@b.test/", "ftp://a.test/@b.test/", "ftppw"],
  ])(
    "a URL a parser reads with special rules still loses its credentials: %s",
    async (raw, shown, hidden) => {
      const survey = await seedSurvey("Special schemes");
      await seedResponses(survey, [{ meta: { url: raw } }]);

      const url = await getResponseFilterValues(survey.id, property(survey, "meta.url"));
      expect(url.values).toEqual([shown]);
      const searched = await getResponseFilterValues(survey.id, property(survey, "meta.url"), {
        search: hidden,
      });
      expect(searched.values).toEqual([]);
    }
  );

  test("scoped to the survey: nothing another survey's responses hold", async () => {
    const survey = await seedSurvey("Mine");
    const other = await seedSurvey("Other");
    await seedResponses(survey, [{ meta: { country: "DE" }, contactAttributes: { plan: "pro" } }]);
    await seedResponses(other, [
      { meta: { country: "LEAK" }, contactAttributes: { plan: "leak", leakKey: "x" } },
    ]);

    expect((await getResponseFilterValues(survey.id, property(survey, "meta.country"))).values).toEqual([
      "DE",
    ]);
    expect((await getResponseFilterValues(survey.id, property(survey, "attribute.plan"))).values).toEqual([
      "pro",
    ]);
    expect(await getResponseContactAttributeKeys(survey.id)).toEqual(["plan"]);
  });
});

describe("getResponseContactAttributeKeys (real Postgres)", () => {
  test("the keys responses hold, sorted, without keys whose every value is null", async () => {
    const survey = await seedSurvey("Keys");
    await seedResponses(survey, [
      { contactAttributes: { plan: "pro", email: null } },
      { contactAttributes: { company: "Acme" } },
      { contactAttributes: Prisma.DbNull },
    ]);

    await expect(getResponseContactAttributeKeys(survey.id)).resolves.toEqual(["company", "plan"]);
  });
});
