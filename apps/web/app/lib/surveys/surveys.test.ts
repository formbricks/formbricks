import { genOptions, t } from "./__mocks__/surveys-fixtures";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import type { TSurveyQuota } from "@formbricks/types/quota";
import { type TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey, TSurveyLanguage } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TLanguage } from "@formbricks/types/workspace";
import { OptionsType } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/response-filter-options";
import { generateElementAndFilterOptions } from "./surveys";

describe("surveys", () => {
  afterEach(() => {
    cleanup();
  });

  describe("generateQuestionAndFilterOptions", () => {
    test("should return question options for basic survey without additional options", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "q1",
                type: TSurveyElementTypeEnum.OpenText,
                headline: { default: "Open Text Question" },
                required: false,
                inputType: "text",
                charLimit: { enabled: false },
              } as TSurveyElement,
            ],
          },
        ],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const result = genOptions(survey);

      expect(result.elementOptions.length).toBeGreaterThan(0);
      expect(result.elementOptions[0].header).toBe(OptionsType.ELEMENTS);
      const elementRows = result.elementFilterOptions.filter((o) => o.type !== "Meta");
      expect(elementRows).toHaveLength(1);
      expect(elementRows[0].id).toBe("q1");
    });

    test("should include tags in options when provided", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const tags: TTag[] = [
        { id: "tag1", name: "Tag 1", workspaceId: "env1", createdAt: new Date(), updatedAt: new Date() },
      ];

      const result = genOptions(survey, { environmentTags: tags });

      const tagsHeader = result.elementOptions.find((opt) => opt.header === OptionsType.TAGS);
      expect(tagsHeader).toBeDefined();
      expect(tagsHeader?.option.length).toBe(1);
      expect(tagsHeader?.option[0].label).toBe("Tag 1");
    });

    test("should include attributes in options when provided", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const result = genOptions(survey, { attributeKeys: ["role"] });

      const attributesHeader = result.elementOptions.find((opt) => opt.header === OptionsType.ATTRIBUTES);
      expect(attributesHeader).toBeDefined();
      expect(attributesHeader?.option.length).toBe(1);
      expect(attributesHeader?.option[0].label).toBe("role");
    });

    test("meta options are catalog-driven, not derived from observed response values (ENG-1848)", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        isCaptureIpEnabled: true,
      } as unknown as TSurvey;

      // No observed values passed at all — the fields must still be offered.
      const result = genOptions(survey);

      const metaHeader = result.elementOptions.find((opt) => opt.header === OptionsType.META);
      expect(metaHeader).toBeDefined();
      const ids = metaHeader?.option.map((o) => o.id) ?? [];
      expect(ids).toContain("utmSource");
      expect(ids).toContain("browser");
      expect(ids).toContain("durationSeconds");
      // Covered elsewhere (response status, date range) or meaningless as user filters.
      for (const excluded of ["responseId", "surveyId", "finished", "startedAt", "language"]) {
        expect(ids).not.toContain(excluded);
      }

      // Seen values load per property when it is opened (ENG-6706), never with the options.
      const utmSource = result.elementFilterOptions.find((o) => o.id === "utmSource");
      expect(utmSource?.filterComboBoxOptions).toEqual([]);
      expect(utmSource?.listsSeenValues).toBe(true);
      expect(utmSource?.fieldDataType).toBe("string");
      // A number entry takes a typed value, and the invite ID is typed text with no list (ADR 0079).
      expect(result.elementFilterOptions.find((o) => o.id === "durationSeconds")?.listsSeenValues).toBe(
        false
      );
    });

    test("labels every meta option through `t()`, the filter-only durationSeconds included", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        isCaptureIpEnabled: true,
      } as unknown as TSurvey;

      const metaOptions =
        genOptions(survey).elementOptions.find((opt) => opt.header === OptionsType.META)?.option ?? [];
      expect(metaOptions.length).toBeGreaterThan(20);

      // `t` here is the identity, so each label IS the key it was routed through — a label derived from
      // the catalog name, such as `Duration Seconds`, carries no key and fails the pattern (ENG-2894).
      for (const { id, label } of metaOptions) {
        expect(label, id).toMatch(/^(workspace\.surveys\.responses|common)\.[a-z_]+$/);
      }
      expect(metaOptions.find((option) => option.id === "durationSeconds")?.label).toBe(
        "workspace.surveys.responses.duration_seconds"
      );
    });

    test("reserved options drop shadowed names and respect the IP capture toggle", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        hiddenFields: { enabled: true, fieldIds: ["url"] },
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        isCaptureIpEnabled: false,
      } as unknown as TSurvey;

      const result = genOptions(survey);

      const metaIds =
        result.elementOptions.find((opt) => opt.header === OptionsType.META)?.option.map((o) => o.id) ?? [];
      expect(metaIds).not.toContain("url"); // the declared field owns the name
      expect(metaIds).not.toContain("ipAddress");
      expect(metaIds).toContain("pagePath");
    });

    test("hidden fields enumerate from the survey's declared ingested fields", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        hiddenFields: { enabled: true, fieldIds: ["segment"] },
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      // A declared field is filterable even before observed values exist.
      const bare = genOptions(survey);
      const bareHeader = bare.elementOptions.find((opt) => opt.header === OptionsType.HIDDEN_FIELDS);
      expect(bareHeader?.option.length).toBe(1);
      expect(bareHeader?.option[0].label).toBe("segment");

      const segment = bare.elementFilterOptions.find((o) => o.type === "Hidden Fields" && o.id === "segment");
      // A text field lists the values its responses hold, loaded when it is opened (ENG-6706).
      expect(segment?.filterComboBoxOptions).toEqual([]);
      expect(segment?.listsSeenValues).toBe(true);
      expect(segment?.filterOptions).toContain("Contains");
      expect(segment?.filterOptions).toContain("Is set");
    });

    test("variables enumerate from the survey's computed fields, keyed by storageKey", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        variables: [{ id: "var_score", name: "score", type: "number", value: 0 }],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const result = genOptions(survey);

      const variablesHeader = result.elementOptions.find((opt) => opt.header === OptionsType.VARIABLES);
      expect(variablesHeader?.option).toEqual([
        { label: "score", type: OptionsType.VARIABLES, id: "var_score" },
      ]);
      const score = result.elementFilterOptions.find((o) => o.type === "Variables" && o.id === "var_score");
      expect(score?.fieldDataType).toBe("number");
      expect(score?.filterOptions).toEqual([
        "Equals",
        "Not equals",
        "Is greater than",
        "Is less than",
        "Is set",
        "Is not set",
      ]);
    });

    test("a calculated true/false field filters by True or False (ENG-6973)", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        embeddedFields: [
          {
            field: {
              key: null,
              name: "qualified",
              source: "computed",
              dataType: "boolean",
              defaultValue: null,
              locked: false,
            },
            link: { storageKey: "var_qualified" },
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      // Not through `asRead`: a true/false field is declared only in the typed rows.
      const result = generateElementAndFilterOptions({
        survey,
        environmentTags: undefined,
        attributeKeys: [],
        quotas: [],
        t,
      });

      const variablesHeader = result.elementOptions.find((opt) => opt.header === OptionsType.VARIABLES);
      expect(variablesHeader?.option).toEqual([
        { label: "qualified", type: OptionsType.VARIABLES, id: "var_qualified" },
      ]);
      const qualified = result.elementFilterOptions.find(
        (o) => o.type === "Variables" && o.id === "var_qualified"
      );
      expect(qualified?.filterOptions).toEqual(["Equals", "Not equals", "Is set", "Is not set"]);
      expect(qualified?.filterComboBoxOptions).toEqual(["true", "false"]);
    });

    test("lists Hidden Fields and Variables above Meta in the filter picker", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        hiddenFields: { enabled: true, fieldIds: ["plan"] },
        variables: [{ id: "var_score", name: "score", type: "number", value: 0 }],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const headers = genOptions(survey).elementOptions.map((opt) => opt.header);

      expect(headers.indexOf(OptionsType.HIDDEN_FIELDS)).toBeGreaterThan(-1);
      expect(headers.indexOf(OptionsType.VARIABLES)).toBeGreaterThan(-1);
      expect(headers.indexOf(OptionsType.HIDDEN_FIELDS)).toBeLessThan(headers.indexOf(OptionsType.META));
      expect(headers.indexOf(OptionsType.VARIABLES)).toBeLessThan(headers.indexOf(OptionsType.META));
    });

    test("should include language options when survey has languages", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
        languages: [{ language: { code: "en" } as unknown as TLanguage } as unknown as TSurveyLanguage],
      } as unknown as TSurvey;

      const result = genOptions(survey);

      const othersHeader = result.elementOptions.find((opt) => opt.header === OptionsType.OTHERS);
      expect(othersHeader).toBeDefined();
      expect(othersHeader?.option.some((o) => o.label === "Language")).toBeTruthy();
    });

    test("should handle all question types correctly", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [
          {
            id: "block1",
            name: "Block 1",
            elements: [
              {
                id: "q1",
                type: TSurveyElementTypeEnum.OpenText,
                headline: { default: "Open Text" },
                required: false,
                inputType: "text",
                charLimit: { enabled: false },
              },
              {
                id: "q2",
                type: TSurveyElementTypeEnum.MultipleChoiceSingle,
                headline: { default: "Multiple Choice Single" },
                required: false,
                choices: [{ id: "c1", label: { default: "Choice 1" } }],
                shuffleOption: "none",
              },
              {
                id: "q3",
                type: TSurveyElementTypeEnum.MultipleChoiceMulti,
                headline: { default: "Multiple Choice Multi" },
                required: false,
                choices: [
                  { id: "c1", label: { default: "Choice 1" } },
                  { id: "other", label: { default: "Other" } },
                ],
                shuffleOption: "none",
              },
              {
                id: "q4",
                type: TSurveyElementTypeEnum.NPS,
                headline: { default: "NPS" },
                required: false,
                lowerLabel: { default: "Not likely" },
                upperLabel: { default: "Very likely" },
              },
              {
                id: "q5",
                type: TSurveyElementTypeEnum.Rating,
                headline: { default: "Rating" },
                required: false,
                scale: "number",
                range: 5,
                lowerLabel: { default: "Low" },
                upperLabel: { default: "High" },
              },
              {
                id: "q6",
                type: TSurveyElementTypeEnum.CTA,
                headline: { default: "CTA" },
                required: false,
                buttonLabel: { default: "Click me" },
                buttonExternal: false,
              },
              {
                id: "q7",
                type: TSurveyElementTypeEnum.PictureSelection,
                headline: { default: "Picture Selection" },
                required: false,
                allowMultiple: false,
                choices: [
                  { id: "p1", imageUrl: "url1" },
                  { id: "p2", imageUrl: "url2" },
                ],
              },
              {
                id: "q8",
                type: TSurveyElementTypeEnum.Matrix,
                headline: { default: "Matrix" },
                required: false,
                rows: [{ id: "r1", label: { default: "Row 1" } }],
                columns: [{ id: "c1", label: { default: "Column 1" } }],
              },
            ] as TSurveyElement[],
          },
        ],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const result = genOptions(survey);

      expect(result.elementFilterOptions.filter((o) => o.type !== "Meta")).toHaveLength(8);
      expect(result.elementFilterOptions.some((o) => o.id === "q1")).toBeTruthy();
      expect(result.elementFilterOptions.some((o) => o.id === "q2")).toBeTruthy();
      expect(result.elementFilterOptions.some((o) => o.id === "q7")).toBeTruthy();
      expect(result.elementFilterOptions.some((o) => o.id === "q8")).toBeTruthy();
    });

    test("reserved fields get operators per dataType (ENG-1848)", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        questions: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const result = genOptions(survey);

      const urlFilterOption = result.elementFilterOptions.find((o) => o.type === "Meta" && o.id === "url");
      expect(urlFilterOption?.filterOptions).toEqual([
        "Equals",
        "Not equals",
        "Contains",
        "Does not contain",
        "Starts with",
        "Does not start with",
        "Ends with",
        "Does not end with",
        "Is set",
        "Is not set",
      ]);

      const screenWidthOption = result.elementFilterOptions.find(
        (o) => o.type === "Meta" && o.id === "screenWidth"
      );
      expect(screenWidthOption?.fieldDataType).toBe("number");
      expect(screenWidthOption?.filterOptions).toEqual([
        "Equals",
        "Not equals",
        "Is greater than",
        "Is less than",
        "Is set",
        "Is not set",
      ]);
    });

    test("should include quota options in filter options when quotas are provided", () => {
      const survey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const quotas = [{ id: "quota1" }];

      const result = genOptions(survey, { quotas: quotas as TSurveyQuota[] });

      const quotaFilterOption = result.elementFilterOptions.find((o) => o.id === "quota1");
      expect(quotaFilterOption).toBeDefined();
      expect(quotaFilterOption?.type).toBe("Quotas");
      expect(quotaFilterOption?.filterOptions).toEqual(["Status"]);
      expect(quotaFilterOption?.filterComboBoxOptions).toEqual([
        "Screened in",
        "Screened out (overquota)",
        "Not in quota",
      ]);
    });
  });
});
