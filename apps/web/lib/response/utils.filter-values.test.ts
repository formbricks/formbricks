import { asRead, ingestedRow } from "./__mocks__/utils-fixtures";
import { describe, expect, test } from "vitest";
import { type TEmbeddedValueResponse } from "@formbricks/types/embedded-data-resolver";
import { TResponse } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import {
  addContactAttributeKeys,
  extractSurveyDetails,
  getResponseReservedFilterValues,
  getResponseVariableFilterValues,
  getResponsesFileName,
} from "./utils";

/** The contact attribute keys of `responses`, the way the export gathers them across its batches. */
const attributeKeysOf = (responses: readonly { contactAttributes?: unknown }[]): string[] => {
  const keys = new Set<string>();
  addContactAttributeKeys(
    keys,
    responses.map(({ contactAttributes }) => ({ contactAttributes: contactAttributes ?? null }))
  );
  return [...keys];
};

describe("Response Utils", () => {
  describe("filter value helpers (ENG-1848)", () => {
    const valueSurvey = asRead({
      id: "s5",
      name: "FilterValuesSurvey",
      blocks: [],
      questions: [],
      type: "link",
      hiddenFields: { enabled: true, fieldIds: [] },
      variables: [
        { id: "var_plan", name: "plan_name", type: "text" as const, value: "" },
        { id: "var_score", name: "score", type: "number" as const, value: 0 },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "e5",
      createdBy: "u5",
      status: "inProgress",
    });

    const mkResponse = (over: Record<string, unknown>): TEmbeddedValueResponse => ({
      id: "r1",
      surveyId: "s5",
      createdAt: new Date(),
      updatedAt: new Date(),
      finished: true,
      language: null,
      data: {},
      variables: {},
      ttc: {},
      meta: {},
      ...over,
    });

    test("reserved values: distinct strings by catalog name, projected (url query-stripped), numbers skipped", () => {
      const values = getResponseReservedFilterValues(valueSurvey, [
        mkResponse({ meta: { utmSource: "newsletter", url: "https://x.test/p?email=leak@x.test" } }),
        mkResponse({ meta: { utmSource: "newsletter", screenWidth: 1280 } }),
        mkResponse({ meta: { utmSource: "ads" } }),
      ]);

      expect(values.utmSource).toEqual(["newsletter", "ads"]);
      // The dropdown gets the projected value, so the query string never leaks into filter options.
      expect(values.url).toEqual(["https://x.test/p"]);
      // Number-typed entries get a numeric input, not an options list.
      expect(values.screenWidth).toBeUndefined();
    });

    test("reserved values respect the per-survey gates", () => {
      const anonymized = { ...valueSurvey, isAnonymizeResponsesEnabled: true } as TSurvey;
      const values = getResponseReservedFilterValues(anonymized, [
        mkResponse({ meta: { country: "DE", utmSource: "ads" } }),
      ]);
      expect(values.country).toBeUndefined();
      expect(values.utmSource).toEqual(["ads"]);
    });

    test("high-cardinality fields are capped instead of shipping every distinct value", () => {
      const responses = Array.from({ length: 60 }, (_, i) =>
        mkResponse({ meta: { pagePath: `/product/${i}` } })
      );
      const values = getResponseReservedFilterValues(valueSurvey, responses);
      expect(values.pagePath).toHaveLength(50);
    });

    test("variable values: distinct strings keyed by storageKey, non-string fields and empties skipped", () => {
      const values = getResponseVariableFilterValues(valueSurvey, [
        mkResponse({ variables: { var_plan: "gold", var_score: 5 } }),
        mkResponse({ variables: { var_plan: "gold" } }),
        mkResponse({ variables: { var_plan: "" } }),
        mkResponse({ variables: { var_plan: "silver" } }),
      ]);

      expect(values.var_plan).toEqual(["gold", "silver"]);
      expect(values.var_score).toBeUndefined();
    });
  });

  describe("getResponsesFileName", () => {
    test("should generate correct filename", () => {
      const surveyName = "Test Survey";
      const extension = "csv";
      const result = getResponsesFileName(surveyName, extension);
      expect(result).toContain("export-test_survey-");
    });
  });

  // TODO: Fix this test after the survey editor poc is merged
  describe("extractSurveyDetails", () => {
    const mockSurvey: Partial<TSurvey> = asRead({
      id: "survey1",
      name: "Test Survey",
      blocks: [
        {
          id: "block1",
          name: "Block 1",
          elements: [
            {
              id: "q1",
              type: TSurveyElementTypeEnum.MultipleChoiceSingle,
              headline: { default: "Question 1" },
              required: true,
              choices: [
                { id: "1", label: { default: "Option 1" } },
                { id: "2", label: { default: "Option 2" } },
              ],
              shuffleOption: "none",
              isDraft: false,
            },
            {
              id: "q2",
              type: TSurveyElementTypeEnum.Matrix,
              headline: { default: "Matrix Question" },
              required: true,
              rows: [
                { id: "r1", label: { default: "Row 1" } },
                { id: "r2", label: { default: "Row 2" } },
              ],
              columns: [
                { id: "c1", label: { default: "Column 1" } },
                { id: "c2", label: { default: "Column 2" } },
              ],
              shuffleOption: "none",
              isDraft: false,
            },
          ],
        },
      ],
      questions: [],
      type: "app",
      hiddenFields: { enabled: true, fieldIds: ["hidden1"] },
      createdAt: new Date(),
      updatedAt: new Date(),
      workspaceId: "env1",
      createdBy: "user1",
      status: "draft",
    });

    const mockResponses: Partial<TResponse>[] = [
      {
        id: "response1",
        surveyId: "survey1",
        data: {},
        meta: { userAgent: { browser: "Chrome" } },
        contactAttributes: { email: "test@example.com" },
        finished: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        tags: [],
      },
    ];

    test("should extract survey details correctly", () => {
      const result = extractSurveyDetails(mockSurvey as TSurvey, attributeKeysOf(mockResponses));
      // Catalog-derived, not first-response-derived: the header exists whatever any response holds.
      expect(result.metaDataFields).toContain("Browser");
      expect(result.metaDataFields).toContain("Utm Source");
      expect(result.metaDataFields).not.toContain("userAgent - browser");
      expect(result.elements).toHaveLength(2); // 1 regular question + 2 matrix rows
      expect(result.hiddenFields).toContain("hidden1");
      expect(result.userAttributes).toContain("email");
    });

    // ENG-3682: a multi-paragraph headline used to export as "First lineSecond line".
    test("separates the paragraphs of an HTML headline with a space in the column header", () => {
      const survey = structuredClone(mockSurvey) as TSurvey;
      survey.blocks[0].elements[0].headline = { default: "<p>First line</p><p>Second line</p>" };

      const result = extractSurveyDetails(survey, attributeKeysOf(mockResponses));

      expect(result.elements[0]).toEqual([
        "1. First line Second line",
        "1. First line Second line - Option ID",
      ]);
    });

    // ENG-7858: a recalled question whose headline holds an incomplete recall token. Before the fix the
    // headline pass never returned.
    test("returns when a recalled question's headline holds an incomplete recall token", () => {
      const openText = (id: string, headline: string) => ({
        id,
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: headline },
        required: false,
        isDraft: false,
      });
      const survey = asRead({
        id: "survey1",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [openText("aaa", "Hi #recall:bbb/fallback:x# there"), openText("bbb", "Name #recall:")],
          },
        ],
        hiddenFields: { enabled: false, fieldIds: [] },
      } as unknown as Partial<TSurvey>);

      const result = extractSurveyDetails(survey, []);

      expect(result.elements).toEqual([["1. Hi @Name #recall: there"], ["2. Name #recall:"]]);
    });

    // ENG-1847: the reserved column set is catalog-derived and stable — the four decisions below
    // (stability, shadowing, anonymize, basics dedupe) are each a rule reused from elsewhere, pinned
    // here so the export cannot drift from the response table.
    describe("reserved export columns (ENG-1847)", () => {
      test("columns are stable: a first response with NO meta still yields every catalog header", () => {
        // The old derivation read the FIRST response's meta keys, so this exact input produced zero
        // meta columns — red under that implementation.
        const bareResponse = { ...mockResponses[0], meta: {} } as TResponse;
        const result = extractSurveyDetails(mockSurvey as TSurvey, attributeKeysOf([bareResponse]));

        expect(result.metaDataFields).toContain("Utm Source");
        expect(result.metaDataFields).toContain("Page Path");
        expect(result.metaDataFields).toContain("Locale");
      });

      test("a survey declaring `url` does not get the reserved Url column — declared owns the name", () => {
        const shadowedSurvey = asRead({
          ...mockSurvey,
          hiddenFields: { enabled: true, fieldIds: ["url", "hidden1"] },
        });

        const result = extractSurveyDetails(shadowedSurvey, attributeKeysOf(mockResponses));

        expect(result.metaDataFields).not.toContain("Url");
        expect(result.hiddenFields).toContain("url");
      });

      test("an anonymized survey keeps the privacy-drop columns; Ip Address still follows its capture toggle", () => {
        // ENG-2892. Anonymize acts at ingest, so responses collected before the toggle still hold
        // country/browser/os/deviceType and the response table keeps showing them — only the export
        // hid them. Red on main, where `Country` was omitted.
        const anonymizedSurvey = {
          ...(mockSurvey as TSurvey),
          isAnonymizeResponsesEnabled: true,
          isCaptureIpEnabled: false,
        } as TSurvey;

        const result = extractSurveyDetails(anonymizedSurvey, attributeKeysOf(mockResponses));

        for (const kept of ["Country", "Browser", "Os", "Device Type", "Utm Source"]) {
          expect(result.metaDataFields).toContain(kept);
        }
        expect(result.metaDataFields).not.toContain("Ip Address");
      });

      test("facts the fixed basic columns already carry never become reserved columns", () => {
        const result = extractSurveyDetails(mockSurvey as TSurvey, attributeKeysOf(mockResponses));

        for (const doubled of ["Response Id", "Survey Id", "Finished", "Started At"]) {
          expect(result.metaDataFields).not.toContain(doubled);
        }
        // finishedAt/durationSeconds are NOT basics-covered — they must be columns.
        expect(result.metaDataFields).toContain("Finished At");
        expect(result.metaDataFields).toContain("Duration Seconds");
      });

      test("ipAddress is a column only when the survey captures it", () => {
        const withIp = { ...(mockSurvey as TSurvey), isCaptureIpEnabled: true } as TSurvey;
        const withoutIp = { ...(mockSurvey as TSurvey), isCaptureIpEnabled: false } as TSurvey;

        expect(extractSurveyDetails(withIp, attributeKeysOf(mockResponses)).metaDataFields).toContain(
          "Ip Address"
        );
        expect(extractSurveyDetails(withoutIp, attributeKeysOf(mockResponses)).metaDataFields).not.toContain(
          "Ip Address"
        );
      });
    });

    test("should collect contact attributes for link surveys too", () => {
      const linkSurvey = { ...mockSurvey, type: "link" } as TSurvey;
      const result = extractSurveyDetails(linkSurvey, attributeKeysOf(mockResponses));
      expect(result.userAttributes).toEqual(["email"]);
    });

    /**
     * ENG-1837: the export columns are built from the survey's Embedded Data definitions rather than
     * `variables` / `hiddenFields`. Both the grouping (both groups labelled by name since ENG-3233)
     * and the order inside each group are user-visible CSV/XLSX header order, so they are asserted
     * exactly, not by membership.
     */
    describe("Embedded Data columns", () => {
      // Legacy columns populated, join absent — `embeddedFields` is cleared explicitly because
      // `mockSurvey` carries the inlined rows a real read would have.
      const legacySurvey = {
        ...mockSurvey,
        variables: [
          { id: "clx0000000000000000000v2", name: "tier", type: "text", value: "" },
          { id: "clx0000000000000000000v1", name: "score", type: "number", value: 0 },
        ],
        hiddenFields: { enabled: true, fieldIds: ["utm_source", "hidden1"] },
        embeddedFields: undefined,
      } as unknown as TSurvey;

      test("reports no Embedded Data columns when the join is absent", () => {
        // ENG-2412 removed the legacy fallback, so the rows are the whole answer. A survey read
        // through a select that omits `selectSurveyEmbeddedDataLinks` exports no variable or hidden
        // field columns at all — which is why every reader's select has to carry that join.
        const result = extractSurveyDetails(legacySurvey, attributeKeysOf(mockResponses));

        expect(result.variables).toEqual([]);
        expect(result.hiddenFields).toEqual([]);
      });

      test("takes the column labels from the rows when the join is present", () => {
        const withRows = {
          ...legacySurvey,
          embeddedFields: [
            {
              field: {
                name: "renamed_tier",
                source: "computed",
                dataType: "string",
                defaultValue: "",
                locked: false,
              },
              link: { storageKey: "clx0000000000000000000v2" },
            },
            {
              field: {
                name: "score",
                source: "computed",
                dataType: "number",
                defaultValue: 0,
                locked: false,
              },
              link: { storageKey: "clx0000000000000000000v1" },
            },
            {
              field: {
                name: "utm_source",
                source: "ingested",
                dataType: "string",
                defaultValue: null,
                locked: false,
              },
              link: { storageKey: "utm_source" },
            },
          ],
        } as TSurvey;

        const result = extractSurveyDetails(withRows, attributeKeysOf(mockResponses));

        expect(result.variables).toEqual(["renamed_tier", "score"]);
        expect(result.hiddenFields).toEqual(["utm_source"]);
      });

      /**
       * ENG-3233. A shared library field's name differs from the key its value is stored under, and
       * so does any renamed local one; the header is the name either way. Red on main, which
       * exported `utm_campaign`.
       */
      test("an ingested column is headed by the field's name, not its storage key", () => {
        const renamed = {
          ...legacySurvey,
          embeddedFields: [ingestedRow("Campaign", "utm_campaign")],
        } as TSurvey;

        expect(extractSurveyDetails(renamed, attributeKeysOf(mockResponses)).hiddenFields).toEqual([
          "Campaign",
        ]);
      });

      test("two ingested fields sharing a name keep distinct headers", () => {
        // Names carry no uniqueness constraint, and the rows below are keyed by header — two equal
        // headers would drop a column's values into the other's.
        const colliding = {
          ...legacySurvey,
          embeddedFields: [ingestedRow("Channel", "utm_channel"), ingestedRow("Channel", "partner_ref")],
        } as TSurvey;

        expect(extractSurveyDetails(colliding, attributeKeysOf(mockResponses)).hiddenFields).toEqual([
          "Channel",
          "Channel (partner_ref)",
        ]);
      });

      /**
       * The other half of the same rule, and the one a name-only allocation misses: the row object
       * is keyed by header across the *whole* schema, not just this group, so a display name equal
       * to a column the export already writes would overwrite that column rather than add one. A
       * storage key never could — it is a safe identifier — but a library field's name is free text.
       */
      test.each([
        ["a fixed column", "Response ID", "resp_id", "Response ID (resp_id)"],
        // `formatFieldNameToTitleCase` heads the reserved `source` entry exactly this way.
        ["a reserved column", "Source", "utm_source", "Source (utm_source)"],
      ])("an ingested field named like %s does not take it", (_case, name, storageKey, expected) => {
        const shadowing = {
          ...legacySurvey,
          embeddedFields: [ingestedRow(name, storageKey)],
        } as TSurvey;

        expect(extractSurveyDetails(shadowing, attributeKeysOf(mockResponses)).hiddenFields).toEqual([
          expected,
        ]);
      });
    });
  });
});
