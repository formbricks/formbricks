import { createBaseFilter, createMockFilter } from "./__mocks__/utils-setup";
import { describe, expect, test } from "vitest";
import {
  TBaseFilters,
  TSegment,
  TSegmentAttributeFilter,
  TSegmentDeviceFilter,
  TSegmentFilter,
  TSegmentPersonFilter,
  TSegmentSegmentFilter,
} from "@formbricks/types/segment";
import {
  addFilterInGroup,
  deleteEmptyGroups,
  formatSegmentDateFields,
  isAdvancedSegment,
  searchForAttributeKeyInSegment,
  toggleFilterConnector,
  toggleGroupConnector,
  updateContactAttributeKeyInFilter,
  updateDeviceTypeInFilter,
  updateFilterValue,
  updateOperatorInFilter,
  updatePersonIdentifierInFilter,
  updateSegmentIdInFilter,
  updateSurveyInteractionValueInFilter,
  withFilterOperator,
} from "./utils";

describe("Segment Utils", () => {
  test("deleteEmptyGroups", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const emptyGroup1 = createBaseFilter([], "and", "eg1");
    const nestedEmptyGroup = createBaseFilter([], "or", "neg1");
    const groupWithEmptyNested = createBaseFilter([nestedEmptyGroup], "and", "gwen1");
    const group: TBaseFilters = [baseFilter1, emptyGroup1, groupWithEmptyNested];

    deleteEmptyGroups(group);

    // Now expect the correct behavior: all empty groups are removed.
    const expectedCorrectResult = [baseFilter1];

    expect(group).toEqual(expectedCorrectResult);
  });

  test("addFilterInGroup", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const emptyGroup = createBaseFilter([], "and", "eg1");
    const nestedFilter = createMockFilter("nf1", "device");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, emptyGroup, nestedGroup];

    const newFilter1 = createMockFilter("newF1", "person");
    const newBaseFilter1 = createBaseFilter(newFilter1, "and", "newBf1");
    addFilterInGroup(group, "eg1", newBaseFilter1);
    expect(group[1].resource as TBaseFilters).toEqual([{ ...newBaseFilter1, connector: null }]); // First filter in group has null connector

    const newFilter2 = createMockFilter("newF2", "segment");
    const newBaseFilter2 = createBaseFilter(newFilter2, "or", "newBf2");
    addFilterInGroup(group, "ng1", newBaseFilter2);
    expect(group[2].resource as TBaseFilters).toEqual([nestedBaseFilter, newBaseFilter2]);
    expect((group[2].resource as TBaseFilters)[1].connector).toBe("or");
  });

  test("toggleGroupConnector", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "device");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    toggleGroupConnector(group, "ng1", "and");
    expect(group[1].connector).toBe("and");

    // Toggle connector of a non-existent group (should do nothing)
    toggleGroupConnector(group, "nonExistent", "and");
    expect(group[1].connector).toBe("and");
  });

  test("toggleFilterConnector", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const filter2 = createMockFilter("f2", "person");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const baseFilter2 = createBaseFilter(filter2, "and", "bf2");
    const nestedFilter = createMockFilter("nf1", "device");
    const nestedBaseFilter = createBaseFilter(nestedFilter, "or", "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "and", "ng1");
    const group: TBaseFilters = [baseFilter1, baseFilter2, nestedGroup];

    toggleFilterConnector(group, "f2", "or");
    expect(group[1].connector).toBe("or");

    toggleFilterConnector(group, "nf1", "and");
    expect((group[2].resource as TBaseFilters)[0].connector).toBe("and");

    // Toggle connector of a non-existent filter (should do nothing)
    toggleFilterConnector(group, "nonExistent", "and");
    expect(group[1].connector).toBe("or");
    expect((group[2].resource as TBaseFilters)[0].connector).toBe("and");
  });

  test("updateOperatorInFilter", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "device");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    updateOperatorInFilter(group, "f1", "notEquals");
    expect((group[0].resource as TSegmentFilter).qualifier.operator).toBe("notEquals");

    updateOperatorInFilter(group, "nf1", "isSet");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentFilter).qualifier.operator).toBe(
      "isSet"
    );

    // Update operator of non-existent filter (should do nothing)
    updateOperatorInFilter(group, "nonExistent", "contains");
    expect((group[0].resource as TSegmentFilter).qualifier.operator).toBe("notEquals");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentFilter).qualifier.operator).toBe(
      "isSet"
    );
  });

  test("updateContactAttributeKeyInFilter", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "attribute");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    updateContactAttributeKeyInFilter(group, "f1", "newKey1");
    expect((group[0].resource as TSegmentAttributeFilter).root.contactAttributeKey).toBe("newKey1");

    updateContactAttributeKeyInFilter(group, "nf1", "newKey2");
    expect(
      ((group[1].resource as TBaseFilters)[0].resource as TSegmentAttributeFilter).root.contactAttributeKey
    ).toBe("newKey2");

    // Update key of non-existent filter (should do nothing)
    updateContactAttributeKeyInFilter(group, "nonExistent", "anotherKey");
    expect((group[0].resource as TSegmentAttributeFilter).root.contactAttributeKey).toBe("newKey1");
    expect(
      ((group[1].resource as TBaseFilters)[0].resource as TSegmentAttributeFilter).root.contactAttributeKey
    ).toBe("newKey2");
  });

  test("updatePersonIdentifierInFilter", () => {
    const filter1 = createMockFilter("f1", "person");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "person");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    updatePersonIdentifierInFilter(group, "f1", "newId1");
    expect((group[0].resource as TSegmentPersonFilter).root.personIdentifier).toBe("newId1");

    updatePersonIdentifierInFilter(group, "nf1", "newId2");
    expect(
      ((group[1].resource as TBaseFilters)[0].resource as TSegmentPersonFilter).root.personIdentifier
    ).toBe("newId2");

    // Update identifier of non-existent filter (should do nothing)
    updatePersonIdentifierInFilter(group, "nonExistent", "anotherId");
    expect((group[0].resource as TSegmentPersonFilter).root.personIdentifier).toBe("newId1");
    expect(
      ((group[1].resource as TBaseFilters)[0].resource as TSegmentPersonFilter).root.personIdentifier
    ).toBe("newId2");
  });

  test("updateSegmentIdInFilter", () => {
    const filter1 = createMockFilter("f1", "segment");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "segment");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    updateSegmentIdInFilter(group, "f1", "newSegId1");
    expect((group[0].resource as TSegmentSegmentFilter).root.segmentId).toBe("newSegId1");
    expect((group[0].resource as TSegmentSegmentFilter).value).toBe("newSegId1");

    updateSegmentIdInFilter(group, "nf1", "newSegId2");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentSegmentFilter).root.segmentId).toBe(
      "newSegId2"
    );
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentSegmentFilter).value).toBe(
      "newSegId2"
    );

    // Update segment ID of non-existent filter (should do nothing)
    updateSegmentIdInFilter(group, "nonExistent", "anotherSegId");
    expect((group[0].resource as TSegmentSegmentFilter).root.segmentId).toBe("newSegId1");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentSegmentFilter).root.segmentId).toBe(
      "newSegId2"
    );
  });

  test("updateFilterValue", () => {
    const filter1 = createMockFilter("f1", "attribute");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "person");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    updateFilterValue(group, "f1", "newValue1");
    expect((group[0].resource as TSegmentFilter).value).toBe("newValue1");

    updateFilterValue(group, "nf1", 123);
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentFilter).value).toBe(123);

    // Update value of non-existent filter (should do nothing)
    updateFilterValue(group, "nonExistent", "anotherValue");
    expect((group[0].resource as TSegmentFilter).value).toBe("newValue1");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentFilter).value).toBe(123);
  });

  test("updateDeviceTypeInFilter", () => {
    const filter1 = createMockFilter("f1", "device");
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const nestedFilter = createMockFilter("nf1", "device");
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group: TBaseFilters = [baseFilter1, nestedGroup];

    updateDeviceTypeInFilter(group, "f1", "phone");
    expect((group[0].resource as TSegmentDeviceFilter).root.deviceType).toBe("phone");
    expect((group[0].resource as TSegmentDeviceFilter).value).toBe("phone");

    updateDeviceTypeInFilter(group, "nf1", "desktop");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentDeviceFilter).root.deviceType).toBe(
      "desktop"
    );
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentDeviceFilter).value).toBe("desktop");

    // Update device type of non-existent filter (should do nothing)
    updateDeviceTypeInFilter(group, "nonExistent", "phone");
    expect((group[0].resource as TSegmentDeviceFilter).root.deviceType).toBe("phone");
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentDeviceFilter).root.deviceType).toBe(
      "desktop"
    );
  });

  test("updateSurveyInteractionValueInFilter", () => {
    const surveyInteractionFilter = {
      id: "si1",
      root: { type: "surveyInteraction" as const },
      qualifier: { operator: "haveSeen" as const },
      value: { surveyScope: "any" as const, surveyIds: [], within: { amount: 1, unit: "months" as const } },
    };
    const baseFilter = createBaseFilter(surveyInteractionFilter, null, "bf1");
    const nested = {
      id: "si2",
      root: { type: "surveyInteraction" as const },
      qualifier: { operator: "haveCompleted" as const },
      value: { surveyScope: "any" as const, surveyIds: [], within: { amount: 1, unit: "months" as const } },
    };
    const nestedBaseFilter = createBaseFilter(nested, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "or", "ng1");
    const group = [baseFilter, nestedGroup];

    updateSurveyInteractionValueInFilter(group, "si1", {
      surveyScope: "specific",
      surveyIds: ["survey_1"],
      within: { amount: 3, unit: "weeks" },
    });
    expect((group[0].resource as TSegmentFilter).value).toEqual({
      surveyScope: "specific",
      surveyIds: ["survey_1"],
      within: { amount: 3, unit: "weeks" },
    });

    updateSurveyInteractionValueInFilter(group, "si2", {
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 12, unit: "days" },
    });
    expect(((group[1].resource as TBaseFilters)[0].resource as TSegmentFilter).value).toEqual({
      surveyScope: "any",
      surveyIds: [],
      within: { amount: 12, unit: "days" },
    });
  });

  test("withFilterOperator returns a copy with the filter's operator changed and leaves the input as it is", () => {
    const segment: TSegment = {
      id: "seg1",
      title: "Test Segment",
      description: "Desc",
      isPrivate: false,
      workspaceId: "workspace1",
      surveys: [],
      filters: [createBaseFilter(createMockFilter("f1", "attribute"), null, "bf1")],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const updated = withFilterOperator(segment, "f1", "notEquals");

    expect((updated.filters[0].resource as TSegmentFilter).qualifier.operator).toBe("notEquals");
    expect((segment.filters[0].resource as TSegmentFilter).qualifier.operator).toBe("equals");
  });

  test("formatSegmentDateFields", () => {
    const dateString = "2023-01-01T12:00:00.000Z";
    const segment: TSegment = {
      id: "seg1",
      title: "Test Segment",
      description: "Desc",
      isPrivate: false,
      workspaceId: "workspace1",
      surveys: ["survey1"],
      filters: [],
      // A string where a Date belongs, as JSON hands one back
      createdAt: dateString as unknown as Date,
      updatedAt: dateString as unknown as Date,
    };

    const formattedSegment = formatSegmentDateFields(segment);
    expect(formattedSegment.createdAt).toBeInstanceOf(Date);
    expect(formattedSegment.updatedAt).toBeInstanceOf(Date);
    expect(formattedSegment.createdAt.toISOString()).toBe(dateString);
    expect(formattedSegment.updatedAt.toISOString()).toBe(dateString);

    // Test with Date objects already (should not change)
    const dateObj = new Date(dateString);
    const segmentWithDates: TSegment = { ...segment, createdAt: dateObj, updatedAt: dateObj };
    const formattedSegment2 = formatSegmentDateFields(segmentWithDates);
    expect(formattedSegment2.createdAt).toBe(dateObj);
    expect(formattedSegment2.updatedAt).toBe(dateObj);
  });

  test("searchForAttributeKeyInSegment", () => {
    const filter1 = createMockFilter("f1", "attribute"); // key: 'email'
    const filter2 = createMockFilter("f2", "person");
    const filter3 = createMockFilter("f3", "attribute");
    (filter3 as TSegmentAttributeFilter).root.contactAttributeKey = "company";
    const baseFilter1 = createBaseFilter(filter1, null, "bf1");
    const baseFilter2 = createBaseFilter(filter2, "and", "bf2");
    const baseFilter3 = createBaseFilter(filter3, "or", "bf3");
    const nestedFilter = createMockFilter("nf1", "attribute");
    (nestedFilter as TSegmentAttributeFilter).root.contactAttributeKey = "role";
    const nestedBaseFilter = createBaseFilter(nestedFilter, null, "nbf1");
    const nestedGroup = createBaseFilter([nestedBaseFilter], "and", "ng1");
    const group: TBaseFilters = [baseFilter1, baseFilter2, nestedGroup, baseFilter3];

    expect(searchForAttributeKeyInSegment(group, "email")).toBe(true);
    expect(searchForAttributeKeyInSegment(group, "company")).toBe(true);
    expect(searchForAttributeKeyInSegment(group, "role")).toBe(true);
    expect(searchForAttributeKeyInSegment(group, "nonExistentKey")).toBe(false);
    expect(searchForAttributeKeyInSegment([], "anyKey")).toBe(false); // Empty filters
  });

  test("isAdvancedSegment", () => {
    const attrFilter = createMockFilter("f_attr", "attribute");
    const personFilter = createMockFilter("f_person", "person");
    const deviceFilter = createMockFilter("f_device", "device");
    const segmentFilter = createMockFilter("f_segment", "segment");

    const baseAttr = createBaseFilter(attrFilter, null);
    const basePerson = createBaseFilter(personFilter, "and");
    const baseDevice = createBaseFilter(deviceFilter, "and");
    const baseSegment = createBaseFilter(segmentFilter, "or");

    // Only attribute/person filters
    const basicFilters: TBaseFilters = [baseAttr, basePerson];
    expect(isAdvancedSegment(basicFilters)).toBe(false);

    // Contains a device filter
    const deviceFilters: TBaseFilters = [baseAttr, baseDevice];
    expect(isAdvancedSegment(deviceFilters)).toBe(true);

    // Contains a segment filter
    const segmentFilters: TBaseFilters = [basePerson, baseSegment];
    expect(isAdvancedSegment(segmentFilters)).toBe(true);

    // Contains a group
    const nestedGroup = createBaseFilter([baseAttr], "and", "ng1");
    const groupFilters: TBaseFilters = [basePerson, nestedGroup];
    expect(isAdvancedSegment(groupFilters)).toBe(true);

    // Empty filters
    expect(isAdvancedSegment([])).toBe(false);
  });
});
