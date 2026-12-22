import { dateRange, survey, t } from "./__mocks__/surveys-fixtures";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { normalizeIngestedValue } from "@formbricks/types/embedded-data-ingest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { SelectedFilterValue } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/components/response-filter-context";
import { OptionsType } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/components/response-filter-options";
import { generateElementAndFilterOptions, getFormattedFilters } from "./surveys";

describe("surveys", () => {
  afterEach(() => {
    cleanup();
  });

  describe("getFormattedFilters", () => {
    // Legacy-derived fields are all string-typed, so craft the typed rows directly.
    const typedSurvey = {
      ...survey,
      embeddedFields: [
        ...(survey.embeddedFields ?? []),
        {
          field: {
            name: "is_pro",
            source: "ingested",
            dataType: "boolean",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "is_pro" },
        },
        {
          field: {
            name: "signup_date",
            source: "ingested",
            dataType: "date",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: "signup_date" },
        },
      ],
    } as TSurvey;

    const boolFilter = (filterValue: string, filterComboBoxValue: string) => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: OptionsType.HIDDEN_FIELDS, label: "is_pro", id: "is_pro" },
            filterType: { filterValue, filterComboBoxValue },
          },
        ],
      };

      return getFormattedFilters(typedSurvey, selectedFilter, { from: undefined });
    };

    test("variables land in the variables group keyed by storageKey, coerced to their dataType", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Variables", label: "score", id: "var_score" },
            filterType: { filterValue: "Is less than", filterComboBoxValue: "5" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.variables?.var_score).toEqual({ op: "lessThan", value: 5 });
    });

    test("boolean and date ingested fields coerce per dataType; invalid numbers drop the row", () => {
      const result = getFormattedFilters(
        typedSurvey,
        {
          responseStatuses: [],
          filter: [
            {
              elementType: { type: "Hidden Fields", label: "is_pro", id: "is_pro" },
              filterType: { filterValue: "Equals", filterComboBoxValue: "true" },
            },
            {
              elementType: { type: "Hidden Fields", label: "signup_date", id: "signup_date" },
              filterType: { filterValue: "Is before", filterComboBoxValue: "2026-01-01" },
            },
            {
              elementType: { type: "Variables", label: "score", id: "var_score" },
              filterType: { filterValue: "Is less than", filterComboBoxValue: "abc" },
            },
          ],
        } as Parameters<typeof getFormattedFilters>[1],
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      // Booleans are stored as the strings the ingest contract writes, so the filter value is one
      // too — a jsonb boolean here matched no row (ENG-3231).
      expect(result.data?.is_pro).toEqual({ op: "equals", value: "true" });
      // Dates ride the comparison ops with the ISO string.
      expect(result.data?.signup_date).toEqual({ op: "lessThan", value: "2026-01-01" });
      // A non-numeric value for a number field cannot form a condition — the row drops.
      expect(result.variables).toBeUndefined();

      // A text op makes no sense on a boolean — dropped rather than matching wrongly.
      expect(boolFilter("Contains", "tru").data?.is_pro).toBeUndefined();

      // Only the exact literals are booleans — "yes" must drop, not coerce to false.
      expect(boolFilter("Equals", "yes").data?.is_pro).toBeUndefined();
    });

    test("a boolean condition carries the same spelling the ingest contract stores", () => {
      // The bug this pins (ENG-3231): the filter sent a real jsonb boolean while every write path
      // stores the string, so `is_pro equals true` matched nothing the moment a boolean field held a
      // value. Asserting against `normalizeIngestedValue` rather than a hand-written "true" is what
      // keeps the two seams from drifting apart again — whatever the ingest contract decides the
      // canonical spelling is, this is the value the filter has to compare against.
      for (const [label, incoming] of [
        ["true", "1"],
        ["false", "off"],
      ] as const) {
        const stored = normalizeIngestedValue(incoming, "boolean");
        expect(stored).toEqual({ value: label });

        expect(boolFilter("Equals", label).data?.is_pro).toEqual({ op: "equals", value: stored?.value });
        expect(boolFilter("Not equals", label).data?.is_pro).toEqual({
          op: "notEquals",
          value: stored?.value,
        });
      }
    });

    test("the picker offers a boolean field exactly the spellings the condition builder accepts", () => {
      // The other half of the contract above. `buildTypedFieldCondition` takes only these two
      // literals and drops the row for anything else, so the picker is what guarantees the value
      // arrives in its stored form. Change this list — to `Yes`/`No`, or back to real booleans —
      // and every boolean filter row silently stops reaching the query instead of failing loudly.
      //
      // Called directly rather than through `genOptions`, whose `asRead` replaces `embeddedFields`
      // with the legacy-derived rows — and those are all string-typed, so the boolean branch under
      // test would never run.
      const { elementFilterOptions } = generateElementAndFilterOptions({
        survey: typedSurvey,
        environmentTags: undefined,
        attributes: {},
        reservedValues: {},
        hiddenFields: {},
        variableValues: {},
        quotas: [],
        t,
      });

      expect(elementFilterOptions.find((option) => option.id === "is_pro")?.filterComboBoxOptions).toEqual([
        "true",
        "false",
      ]);
    });

    test("a date row reaches the data group as the window its value names", () => {
      // The bug this pins (ENG-3232): the row's value is day-granular — the picker is an
      // `<input type="date">` — while the column stores whatever arrived, so `equals` compared a day
      // against an instant and missed it, and `Is after` matched instants on the day it excluded.
      const dateFilter = (filterValue: string, filterComboBoxValue: string) =>
        getFormattedFilters(
          typedSurvey,
          {
            responseStatuses: [],
            filter: [
              {
                elementType: {
                  type: OptionsType.HIDDEN_FIELDS,
                  label: "signup_date",
                  id: "signup_date",
                },
                filterType: { filterValue, filterComboBoxValue },
              },
            ],
          },
          { from: undefined }
        ).data?.signup_date;

      const min = "2026-09-01";
      const max = "2026-09-02";

      expect(dateFilter("Equals", min)).toEqual({ op: "inRange", min, max });
      expect(dateFilter("Not equals", min)).toEqual({ op: "notInRange", min, max });
      expect(dateFilter("Is after", min)).toEqual({ op: "greaterEqual", value: max });
      expect(dateFilter("Is before", min)).toEqual({ op: "lessThan", value: min });
      // Presence still answers on the data group's own vocabulary, window or not.
      expect(dateFilter("Is set", "")).toEqual({ op: "submitted" });
    });

    test("ingested presence maps onto the data group's submitted/skipped vocabulary", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Hidden Fields", label: "plan", id: "plan" },
            filterType: { filterValue: "Is not set", filterComboBoxValue: undefined },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.data?.plan).toEqual({ op: "skipped" });
    });

    test("should handle multiple filters together", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: ["complete"],
        filter: [
          {
            elementType: {
              type: "Elements",
              label: "NPS",
              id: "npsQ",
              elementType: TSurveyElementTypeEnum.NPS,
            },
            filterType: { filterValue: "Is more than", filterComboBoxValue: "7" },
          },
          {
            elementType: { type: "Tags", label: "Tag 1", id: "tag1" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Applied" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      expect(result.finished).toBe(true);
      expect(result.createdAt).toBeDefined();
      expect(result.data?.npsQ).toEqual({ op: "greaterThan", value: 7 });
      expect(result.tags?.applied).toContain("Tag 1");
    });

    test("should format URL meta filters with string operations", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "url", id: "url" },
            filterType: { filterValue: "Contains", filterComboBoxValue: "example.com" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      expect(result.reserved?.url).toEqual({ op: "contains", value: "example.com" });
    });

    test("should format URL meta filters with all supported string operations", () => {
      const testCases = [
        { filterValue: "Equals", expected: { op: "equals", value: "https://example.com" } },
        { filterValue: "Not equals", expected: { op: "notEquals", value: "https://example.com" } },
        { filterValue: "Contains", expected: { op: "contains", value: "example.com" } },
        { filterValue: "Does not contain", expected: { op: "doesNotContain", value: "test.com" } },
        { filterValue: "Starts with", expected: { op: "startsWith", value: "https://" } },
        { filterValue: "Does not start with", expected: { op: "doesNotStartWith", value: "http://" } },
        { filterValue: "Ends with", expected: { op: "endsWith", value: ".com" } },
        { filterValue: "Does not end with", expected: { op: "doesNotEndWith", value: ".org" } },
      ];

      testCases.forEach(({ filterValue, expected }) => {
        const selectedFilter: SelectedFilterValue = {
          responseStatuses: [],
          filter: [
            {
              elementType: { type: "Meta", label: "url", id: "url" },
              filterType: { filterValue, filterComboBoxValue: expected.value },
            },
          ],
        } as SelectedFilterValue;

        const result = getFormattedFilters(survey, selectedFilter, dateRange);
        expect(result.reserved?.url).toEqual(expected);
      });
    });

    test("should handle URL meta filters with empty string values", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "url", id: "url" },
            filterType: { filterValue: "Contains", filterComboBoxValue: "" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      expect(result.reserved?.url).toBeUndefined();
    });

    test("should handle URL meta filters with whitespace-only values", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "url", id: "url" },
            filterType: { filterValue: "Contains", filterComboBoxValue: "   " },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      // A whitespace-only value cannot form a condition; the row drops instead of matching nothing.
      expect(result.reserved?.url).toBeUndefined();
    });

    test("should still handle existing meta filters with array values", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "source", id: "source" },
            filterType: { filterValue: "Equals", filterComboBoxValue: ["google"] },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      expect(result.reserved?.source).toEqual({ op: "equals", value: "google" });
    });

    test("should handle mixed URL and traditional meta filters", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Meta", label: "url", id: "url" },
            filterType: { filterValue: "Contains", filterComboBoxValue: "formbricks.com" },
          },
          {
            elementType: { type: "Meta", label: "source", id: "source" },
            filterType: { filterValue: "Equals", filterComboBoxValue: ["newsletter"] },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(survey, selectedFilter, dateRange);

      expect(result.reserved?.url).toEqual({ op: "contains", value: "formbricks.com" });
      expect(result.reserved?.source).toEqual({ op: "equals", value: "newsletter" });
    });

    test("should filter by quota with screened in status", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Quotas", label: "Quota 1", id: "quota1" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Screened in" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.quotas?.quota1).toEqual({ op: "screenedIn" });
    });

    test("should filter by quota with screened out status", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Quotas", label: "Quota 1", id: "quota1" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Screened out (overquota)" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.quotas?.quota1).toEqual({ op: "screenedOut" });
    });

    test("should filter by quota with not in quota status", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Quotas", label: "Quota 1", id: "quota1" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Not in quota" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.quotas?.quota1).toEqual({ op: "screenedOutNotInQuota" });
    });

    test("should filter by multiple quotas with different statuses", () => {
      const selectedFilter: SelectedFilterValue = {
        responseStatuses: [],
        filter: [
          {
            elementType: { type: "Quotas", label: "Quota 1", id: "quota1" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Screened in" },
          },
          {
            elementType: { type: "Quotas", label: "Quota 2", id: "quota2" },
            filterType: { filterValue: undefined, filterComboBoxValue: "Not in quota" },
          },
        ],
      } as SelectedFilterValue;

      const result = getFormattedFilters(
        survey,
        selectedFilter,
        {} as Parameters<typeof getFormattedFilters>[2]
      );

      expect(result.quotas?.quota1).toEqual({ op: "screenedIn" });
      expect(result.quotas?.quota2).toEqual({ op: "screenedOutNotInQuota" });
    });
  });
});
