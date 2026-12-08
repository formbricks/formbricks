import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { type TResponseFilterCriteria } from "@formbricks/types/responses";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { resetDb } from "@/integration/reset-db";
import { buildWhereClause } from "@/lib/response/where-clause";

/**
 * Option filters against real Postgres when options have earlier texts (ADR 0069): an answer saved
 * before an editor changed an option's text, or in another language, is found by a filter on that
 * option, and an Other filter does not read an earlier text as a write-in.
 */

const MULTI_ID = "qMulti";
const SINGLE_ID = "qSingle";
const MATRIX_ID = "qMatrix";
const RANKING_ID = "qRanking";
const COLOR_ID = "qColor";
const COLORS_ID = "colors";

const apple = {
  id: "apple",
  label: { default: "Apple", de: "Apfel" },
  earlierLabels: { default: ["Pear"] },
};
const banana = { id: "banana", label: { default: "Banana", de: "Banane" } };

// "Rot" is one option's German text and the other's default one (ADR 0069 review).
const COLOR_CHOICES = [
  { id: "red", label: { default: "Red", de: "Rot" } },
  { id: "rot", label: { default: "Rot", de: "Drehung" } },
  { id: "other", label: { default: "Other", de: "Andere" } },
];

const BLOCKS = [
  {
    id: "clbk1234567890123456789014",
    name: "Main Block",
    elements: [
      {
        id: MULTI_ID,
        type: "multipleChoiceMulti",
        headline: { default: "Pick many" },
        required: false,
        shuffleOption: "none",
        choices: [
          apple,
          banana,
          { id: "other", label: { default: "Other" }, earlierLabels: { default: ["Something else"] } },
        ],
      },
      {
        id: SINGLE_ID,
        type: "multipleChoiceSingle",
        headline: { default: "Pick one" },
        required: false,
        shuffleOption: "none",
        choices: [apple, banana],
      },
      {
        id: MATRIX_ID,
        type: "matrix",
        headline: { default: "Rate" },
        required: false,
        shuffleOption: "none",
        rows: [
          { id: "price", label: { default: "Price" }, earlierLabels: { default: ["Cost"] } },
          { id: "speed", label: { default: "Speed" } },
        ],
        columns: [
          { id: "fair", label: { default: "Fair" }, earlierLabels: { default: ["OK"] } },
          { id: "good", label: { default: "Good" } },
        ],
      },
      {
        id: RANKING_ID,
        type: "ranking",
        headline: { default: "Order" },
        required: false,
        shuffleOption: "none",
        choices: [apple, banana, { id: "cherry", label: { default: "Cherry" } }],
      },
      {
        id: COLOR_ID,
        type: "multipleChoiceSingle",
        headline: { default: "Colour" },
        required: false,
        shuffleOption: "none",
        choices: COLOR_CHOICES,
      },
      {
        id: COLORS_ID,
        type: "multipleChoiceMulti",
        headline: { default: "Colours" },
        required: false,
        shuffleOption: "none",
        choices: COLOR_CHOICES,
      },
    ],
  },
];

const LANGUAGES = [
  { default: true, enabled: true, language: { code: "en" } },
  { default: false, enabled: true, language: { code: "de" } },
];

/** The survey as `buildWhereClause` reads it: it only ever touches `blocks`. */
const survey = { id: "unused", blocks: BLOCKS, languages: LANGUAGES } as unknown as TSurvey;

const CASES: { name: string; data: Record<string, unknown>; language?: string | null }[] = [
  { name: "multi: earlier text", data: { [MULTI_ID]: ["Pear"] } },
  { name: "multi: german text", data: { [MULTI_ID]: ["Apfel"] } },
  { name: "multi: current text", data: { [MULTI_ID]: ["Apple"] } },
  { name: "multi: other option", data: { [MULTI_ID]: ["Banana"] } },
  { name: "multi: write-in", data: { [MULTI_ID]: ["Kiwi"] } },
  { name: "multi: earlier text + write-in", data: { [MULTI_ID]: ["Pear", "Kiwi"] } },
  { name: "single: earlier text", data: { [SINGLE_ID]: "Pear" } },
  { name: "single: current text", data: { [SINGLE_ID]: "Apple" } },
  { name: "single: other option", data: { [SINGLE_ID]: "Banana" } },
  { name: "matrix: earlier row and column", data: { [MATRIX_ID]: { Cost: "OK" } } },
  { name: "matrix: current row and column", data: { [MATRIX_ID]: { Price: "Fair" } } },
  { name: "matrix: other column", data: { [MATRIX_ID]: { Price: "Good" } } },
  { name: "ranking: earlier text", data: { [RANKING_ID]: ["Pear", "Banana", "Cherry"] } },
  { name: "ranking: without apple", data: { [RANKING_ID]: ["Banana", "Cherry"] } },
  { name: "colour: red in german", data: { [COLOR_ID]: "Rot" }, language: "DE" },
  { name: "colour: rot in default", data: { [COLOR_ID]: "Rot" }, language: null },
  { name: "colour: red in default", data: { [COLOR_ID]: "Red" }, language: "en" },
  { name: "colour: write-in", data: { [COLOR_ID]: "Blue" }, language: null },
  { name: "colours: red in german", data: { [COLORS_ID]: ["Rot"] }, language: "de" },
  { name: "colours: rot in default", data: { [COLORS_ID]: ["Rot"] }, language: null },
  { name: "colours: write-in", data: { [COLORS_ID]: ["Blau"] }, language: "de" },
];

let surveyId: string;
let idsByName: Map<string, string>;

const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "Filter Org" } });
  const workspace = await prisma.workspace.create({
    data: { name: "Filter Workspace", organizationId: organization.id },
  });
  const created = await prisma.survey.create({
    data: {
      name: "Filter Survey",
      type: "link",
      status: "inProgress",
      workspaceId: workspace.id,
      blocks: BLOCKS,
    },
    select: { id: true },
  });
  surveyId = created.id;

  idsByName = new Map();
  for (const testCase of CASES) {
    const response = await prisma.response.create({
      data: { surveyId, finished: true, data: testCase.data as never, language: testCase.language },
      select: { id: true },
    });
    idsByName.set(testCase.name, response.id);
  }
};

/** Names of the responses the filter selects, sorted so assertions are order-independent. */
const matchingNames = async (filterCriteria: TResponseFilterCriteria): Promise<string[]> => {
  const where = { surveyId, ...buildWhereClause(survey, filterCriteria) };
  const rows = await prisma.response.findMany({ where, select: { id: true } });
  const nameById = new Map([...idsByName].map(([name, id]) => [id, name]));
  return rows.map((row) => nameById.get(row.id) ?? row.id).sort((a, b) => a.localeCompare(b));
};

beforeEach(async () => {
  await resetDb();
  await seed();
});

describe("option filters with earlier texts (ADR 0069)", () => {
  test("a filter on an option finds its answers by earlier text and in another language", async () => {
    expect(await matchingNames({ data: { [MULTI_ID]: { op: "includesOne", value: ["Apple"] } } })).toEqual([
      "multi: current text",
      "multi: earlier text",
      "multi: earlier text + write-in",
      "multi: german text",
    ]);
    expect(await matchingNames({ data: { [SINGLE_ID]: { op: "includesOne", value: ["Apple"] } } })).toEqual([
      "single: current text",
      "single: earlier text",
    ]);
  });

  test("an Other filter does not read an earlier text as a write-in", async () => {
    expect(await matchingNames({ data: { [MULTI_ID]: { op: "includesOne", value: ["Other"] } } })).toEqual([
      "multi: earlier text + write-in",
      "multi: write-in",
    ]);
  });

  test("an Other filter by Other's earlier text still finds the write-ins", async () => {
    expect(
      await matchingNames({ data: { [MULTI_ID]: { op: "includesOne", value: ["Something else"] } } })
    ).toEqual(["multi: earlier text + write-in", "multi: write-in"]);
  });

  test("includes all needs each option, by any of its texts", async () => {
    expect(
      await matchingNames({ data: { [MULTI_ID]: { op: "includesAll", value: ["Apple", "Other"] } } })
    ).toEqual(["multi: earlier text + write-in"]);
  });

  test("includes all on a ranking needs each option, by any of its texts", async () => {
    expect(
      await matchingNames({ data: { [RANKING_ID]: { op: "includesAll", value: ["Apple", "Banana"] } } })
    ).toEqual(["ranking: earlier text"]);
  });

  test("a text two options share across languages names the option of the response's language", async () => {
    expect(await matchingNames({ data: { [COLOR_ID]: { op: "includesOne", value: ["Red"] } } })).toEqual([
      "colour: red in default",
      "colour: red in german",
    ]);
    expect(await matchingNames({ data: { [COLOR_ID]: { op: "includesOne", value: ["Rot"] } } })).toEqual([
      "colour: rot in default",
    ]);
  });

  test("with Other selected, an option's text excludes an answer only in the languages it names it", async () => {
    expect(
      await matchingNames({ data: { [COLOR_ID]: { op: "includesOne", value: ["Red", "Other"] } } })
    ).toEqual(["colour: red in default", "colour: red in german", "colour: write-in"]);
    expect(
      await matchingNames({ data: { [COLOR_ID]: { op: "includesOne", value: ["Rot", "Other"] } } })
    ).toEqual(["colour: rot in default", "colour: write-in"]);
    expect(
      await matchingNames({ data: { [COLORS_ID]: { op: "includesOne", value: ["Red", "Other"] } } })
    ).toEqual(["colours: red in german", "colours: write-in"]);
    expect(
      await matchingNames({ data: { [COLORS_ID]: { op: "includesOne", value: ["Rot", "Other"] } } })
    ).toEqual(["colours: rot in default", "colours: write-in"]);
  });

  test("a matrix filter finds a row and column by their earlier texts", async () => {
    expect(
      await matchingNames({ data: { [MATRIX_ID]: { op: "matrix", value: { Price: "Fair" } } } })
    ).toEqual(["matrix: current row and column", "matrix: earlier row and column"]);
  });
});
