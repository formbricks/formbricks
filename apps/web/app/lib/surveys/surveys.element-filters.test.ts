import { dateRange, genOptions, survey } from "./__mocks__/surveys-fixtures";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import type { TSurveyQuota } from "@formbricks/types/quota";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import {
  DateRange,
  SelectedFilterValue,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import { getFormattedFilters } from "./surveys";

describe("surveys", () => {
  afterEach(() => {
    cleanup();
  });

  describe("generateQuestionAndFilterOptions", () => {
    test("should include multiple quota options when multiple quotas are provided", () => {
      const quotaSurvey = {
        id: "survey1",
        name: "Test Survey",
        blocks: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        status: "draft",
      } as unknown as TSurvey;

      const quotas = [{ id: "quota1" }, { id: "quota2" }];

      const result = genOptions(quotaSurvey, { quotas: quotas as TSurveyQuota[] });

      const quota1 = result.elementFilterOptions.find((o) => o.id === "quota1");
      const quota2 = result.elementFilterOptions.find((o) => o.id === "quota2");

      expect(quota1).toBeDefined();
      expect(quota2).toBeDefined();
      expect(quota1?.filterComboBoxOptions).toEqual([
        "Screened in",
        "Screened out (overquota)",
        "Not in quota",
      ]);
      expect(quota2?.filterComboBoxOptions).toEqual([
        "Screened in",
        "Screened out (overquota)",
        "Not in quota",
      ]);
    });
  });

  describe("getFormattedFilters", () => {
    test("should return empty filters when no selections", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [],
      };

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(Object.keys(result)).toHaveLength(0);
    });

    test("should filter by completed responses", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: ["complete"],
        filter: [],
      };

      const result = getFormattedFilters(survey, selectedFilter, { from: undefined });

      expect(result.finished).toBe(true);
    });

    test("should filter by the Low quality outcome without touching finished", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: ["lowQuality"],
        filter: [],
      };

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.outcome).toBe("lowQuality");
      expect(result.finished).toBeUndefined();
    });

    test("should filter by date range", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [],
      };

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      expect(result.createdAt).toBeDefined();
      expect(result.createdAt?.min).toEqual(dateRange.from);
      expect(result.createdAt?.max).toEqual(dateRange.to);
    });

    test("should filter by tags", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Tags", label: "Tag 1", id: "tag1" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Applied" },
          },
          {
            elementType: { type: "Tags", label: "Tag 2", id: "tag2" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Not applied" },
          },
        ] as SelectedFilterValue["filter"],
      };

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.tags?.applied).toContain("Tag 1");
      expect(result.tags?.notApplied).toContain("Tag 2");
    });

    test("should filter by open text questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Open Text",
              id: "openTextQ",
              elementType: TSurveyElementTypeEnum.OpenText,
            },
            filterType: { filterValue: undefined, filterComboBoxValue: "Filled out" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.openTextQ).toEqual({ op: "filledOut" });
    });

    test("should filter by address questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Address",
              id: "addressQ",
              elementType: TSurveyElementTypeEnum.Address,
            },
            filterType: { filterValue: undefined, filterComboBoxValue: "Skipped" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.addressQ).toEqual({ op: "skipped" });
    });

    test("should filter by contact info questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Contact Info",
              id: "contactQ",
              elementType: TSurveyElementTypeEnum.ContactInfo,
            },
            filterType: { filterValue: undefined, filterComboBoxValue: "Filled out" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.contactQ).toEqual({ op: "filledOut" });
    });

    test("should filter by ranking questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Ranking",
              id: "rankingQ",
              elementType: TSurveyElementTypeEnum.Ranking,
            },
            filterType: { filterValue: undefined, filterComboBoxValue: "Filled out" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.rankingQ).toEqual({ op: "submitted" });
    });

    test("should filter by multiple choice single questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "MC Single",
              id: "mcSingleQ",
              elementType: TSurveyElementTypeEnum.MultipleChoiceSingle,
            },
            filterType: { filterValue: "Includes either", filterComboBoxValue: ["Choice 1"] },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.mcSingleQ).toEqual({ op: "includesOne", value: ["Choice 1"] });
    });

    test("should filter by multiple choice multi questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "MC Multi",
              id: "mcMultiQ",
              elementType: TSurveyElementTypeEnum.MultipleChoiceMulti,
            },
            filterType: { filterValue: "Includes all", filterComboBoxValue: ["Choice 1", "Choice 2"] },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.mcMultiQ).toEqual({ op: "includesAll", value: ["Choice 1", "Choice 2"] });
    });

    test("should filter by NPS questions with different operations", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "NPS",
              id: "npsQ",
              elementType: TSurveyElementTypeEnum.NPS,
            },
            filterType: { filterValue: "Is equal to", filterComboBoxValue: "7" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.npsQ).toEqual({ op: "equals", value: 7 });
    });

    test("should filter by rating questions with less than operation", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Rating",
              id: "ratingQ",
              elementType: TSurveyElementTypeEnum.Rating,
            },
            filterType: { filterValue: "Is less than", filterComboBoxValue: "4" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.ratingQ).toEqual({ op: "lessThan", value: 4 });
    });

    test("should filter by CTA questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "CTA",
              id: "ctaQ",
              elementType: TSurveyElementTypeEnum.CTA,
            },
            filterType: { filterValue: undefined, filterComboBoxValue: "Clicked" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.ctaQ).toEqual({ op: "clicked" });
    });

    test("should filter by consent questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Consent",
              id: "consentQ",
              elementType: TSurveyElementTypeEnum.Consent,
            },
            filterType: { filterValue: undefined, filterComboBoxValue: "Accepted" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.consentQ).toEqual({ op: "accepted" });
    });

    test("should filter by picture selection questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Picture",
              id: "pictureQ",
              elementType: TSurveyElementTypeEnum.PictureSelection,
            },
            filterType: { filterValue: "Includes either", filterComboBoxValue: ["Picture 1"] },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.pictureQ).toEqual({ op: "includesOne", value: ["p1"] });
    });

    test("should filter by matrix questions", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "Matrix",
              id: "matrixQ",
              elementType: TSurveyElementTypeEnum.Matrix,
            },
            filterType: { filterValue: "Row 1", filterComboBoxValue: "Column 1" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.matrixQ).toEqual({ op: "matrix", value: { "Row 1": "Column 1" } });
    });

    test("rules on two rows of one matrix share its condition", () => {
      const row = (filterValue: string, filterComboBoxValue: string) => ({
        elementType: {
          type: "Elements",
          label: "Matrix",
          id: "matrixQ",
          elementType: TSurveyElementTypeEnum.Matrix,
        },
        filterType: { filterValue, filterComboBoxValue },
      });
      const result = getFormattedFilters(
        survey,
        {
          responseStatuses: [],
          filter: [row("Row 1", "Column 1"), row("Row 2", "Column 2")],
        } as SelectedFilterValue,
        {} as DateRange
      );

      expect(result.data?.matrixQ).toEqual({
        op: "matrix",
        value: { "Row 1": "Column 1", "Row 2": "Column 2" },
      });
    });

    test("should filter by hidden fields", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Hidden Fields", label: "plan", id: "plan" },
            filterType: { filterValue: "Equals", filterComboBoxValue: "pro" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.plan).toEqual({ op: "equals", value: "pro" });
    });

    test("should filter by attributes", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Attributes", label: "role", id: "role" },
            filterType: { filterValue: "Not equals", filterComboBoxValue: "admin" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.contactAttributes?.role).toEqual({ op: "notEquals", value: "admin" });
    });

    test("should filter by other filters", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Other Filters", label: "Language", id: "language" },
            filterType: { filterValue: "Equals", filterComboBoxValue: "en" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.others?.Language).toEqual({ op: "equals", value: "en" });
    });

    test("reserved fields land in the reserved group, keyed by catalog name (ENG-1848)", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "Source", id: "source" },
            filterType: { filterValue: "Not equals", filterComboBoxValue: "web" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.reserved?.source).toEqual({ op: "notEquals", value: "web" });
      expect(result.meta).toBeUndefined();
    });

    test("number-typed reserved values are sent as numbers, presence ops carry no value", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "Screen Width", id: "screenWidth" },
            filterType: { filterValue: "Is greater than", filterComboBoxValue: "1000" },
          },
          {
            elementType: { type: "Meta", label: "UTM Source", id: "utmSource" },
            filterType: { filterValue: "Is set", filterComboBoxValue: undefined },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.reserved?.screenWidth).toEqual({ op: "greaterThan", value: 1000 });
      expect(result.reserved?.utmSource).toEqual({ op: "isSet" });
    });

    test("fails closed: an unknown or shadowed reserved id emits nothing", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "Nope", id: "notInCatalog" },
            filterType: { filterValue: "Equals", filterComboBoxValue: "x" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.reserved).toBeUndefined();
    });
  });
});
