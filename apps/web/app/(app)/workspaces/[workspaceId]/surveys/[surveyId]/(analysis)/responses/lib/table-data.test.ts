import { describe, expect, test } from "vitest";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { TResponseWithQuotas } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { mapResponsesToTableData } from "./table-data";

const embedded = (source: "computed" | "ingested", storageKey: string): TLinkedEmbeddedField => ({
  field: { key: null, name: storageKey, source, dataType: "string", defaultValue: null, locked: false },
  link: { storageKey },
});

const blocks = [
  {
    id: "block1",
    name: "Block 1",
    elements: [
      { id: "q1", type: TSurveyElementTypeEnum.OpenText, headline: { default: "Q1" }, required: false },
      { id: "addr", type: TSurveyElementTypeEnum.Address, headline: { default: "Address" }, required: false },
      { id: "grid", type: TSurveyElementTypeEnum.Matrix, headline: { default: "Grid" }, required: false },
    ],
  },
];

const embeddedFields = [embedded("computed", "score"), embedded("ingested", "plan")];

/**
 * A survey that counts how often the mapper reads its blocks and Embedded Data rows. Getters cannot be
 * expressed on the parsed `TSurvey` type, hence the cast.
 */
const countingSurvey = () => {
  const reads = { blocks: 0, embeddedFields: 0 };
  const survey = {
    id: "survey1",
    get blocks() {
      reads.blocks++;
      return blocks;
    },
    get embeddedFields() {
      reads.embeddedFields++;
      return embeddedFields;
    },
  } as unknown as TSurvey;
  return { survey, reads };
};

const response = (id: string) =>
  ({
    id,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    finished: true,
    surveyId: "survey1",
    contact: null,
    contactAttributes: null,
    data: {
      q1: `answer ${id}`,
      addr: ["Main St 1", "", "Berlin", "", "10115", "Germany"],
      grid: { "Row A": "Good" },
      plan: "pro",
    },
    variables: { score: 7 },
    meta: {},
    tags: [],
    language: "default",
    singleUseId: null,
    ttc: {},
    endingId: null,
    displayId: null,
  }) as unknown as TResponseWithQuotas;

describe("mapResponsesToTableData", () => {
  test("reads the survey's elements and Embedded Data once per mapping, not once per response", () => {
    const one = countingSurvey();
    mapResponsesToTableData([response("r1")], one.survey, "en-US");

    const many = countingSurvey();
    mapResponsesToTableData(
      Array.from({ length: 50 }, (_, i) => response(`r${i}`)),
      many.survey,
      "en-US"
    );

    expect(many.reads).toEqual(one.reads);
  });

  test("flattens each response into the table's row shape", () => {
    const { survey } = countingSurvey();
    const [row] = mapResponsesToTableData([response("r1")], survey, "en-US");

    expect(row.responseId).toBe("r1");
    expect(row.status).toBe("complete");
    expect(row.responseData).toEqual({
      q1: "answer r1",
      addressLine1: "Main St 1",
      addressLine2: "",
      city: "Berlin",
      state: "",
      zip: "10115",
      country: "Germany",
      "Row A": "Good",
      plan: "pro",
    });
    expect(row.variables).toEqual({ score: 7 });
  });
});

describe("mapResponsesToTableData: form fields", () => {
  test("keeps the form's answer apart from the row labels of a matrix", () => {
    const survey = {
      id: "survey1",
      embeddedFields: [],
      blocks: [
        {
          id: "b1",
          elements: [
            {
              id: "form",
              type: TSurveyElementTypeEnum.FormFields,
              headline: { default: "About you" },
              fields: [
                { id: "company", label: { default: "Company" } },
                { id: "seats", label: { default: "Seats" } },
              ],
            },
            { id: "matrix", type: TSurveyElementTypeEnum.Matrix },
          ],
        },
      ],
    } as unknown as TSurvey;
    const [row] = mapResponsesToTableData(
      [
        {
          ...response("r1"),
          data: { form: { company: "Acme" }, matrix: { "form.company": "Good" } },
          variables: {},
        },
      ],
      survey,
      "en-US"
    );
    expect(row.responseData.form).toEqual({ company: "Acme" });
    expect(row.responseData["form.company"]).toBe("Good");
  });
});
