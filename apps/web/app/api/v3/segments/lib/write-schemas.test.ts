import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { z } from "zod";
import {
  SEGMENT_DESCRIPTION_MAX_LENGTH,
  SEGMENT_TITLE_MAX_LENGTH,
} from "@/app/api/internal/segments/schemas";
import { ZV3CreateSegmentBody, ZV3PatchSegmentBody, ZV3SegmentIdParams } from "./write-schemas";

/**
 * The segment write schemas are hand-typed (a recursive filter tree can't be generated), so these tests
 * are what ties them to the contract: the published examples parse, the published caps are the enforced
 * ones, and what the contract refuses with a 400 is refused here.
 */

const CUID = "clsg1234567890123456789012";
const FILTERS = [
  {
    id: "lxqj7f0m3k2a9b8c7d6e5f4g",
    connector: null,
    resource: {
      id: "m3k2a9b8c7d6e5f4glxqj7f0",
      root: { type: "attribute", contactAttributeKey: "plan" },
      qualifier: { operator: "equals" },
      value: "Pro",
    },
  },
];

const component = (name: string): Record<string, unknown> =>
  parse(
    readFileSync(
      resolve(process.cwd(), `../../docs/api-v3-reference/src/components/schemas/${name}.yml`),
      "utf8"
    )
  ) as Record<string, unknown>;

const issuePaths = (schema: z.ZodType, input: unknown): string[] => {
  const parsed = schema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
};

describe("the contract's examples", () => {
  test.each([
    ["CreateSegmentRequest", ZV3CreateSegmentBody],
    ["PatchSegmentRequest", ZV3PatchSegmentBody],
  ] as const)("%s's example parses", (name, schema) => {
    expect(schema.safeParse(component(name).example).success).toBe(true);
  });

  test.each(["CreateSegmentRequest", "PatchSegmentRequest"])("%s publishes the enforced caps", (name) => {
    const properties = component(name).properties as Record<string, { maxLength?: number }>;
    expect(properties.title.maxLength).toBe(SEGMENT_TITLE_MAX_LENGTH);
    expect(properties.description.maxLength).toBe(SEGMENT_DESCRIPTION_MAX_LENGTH);
  });
});

describe("ZV3CreateSegmentBody", () => {
  test("takes a title, a nullable description and filters", () => {
    expect(ZV3CreateSegmentBody.parse({ title: "Pro", description: null, filters: FILTERS })).toEqual({
      title: "Pro",
      description: null,
      filters: FILTERS,
    });
  });

  test("refuses unknown top-level keys, isPrivate and workspaceId included", () => {
    for (const extra of [{ isPrivate: true }, { workspaceId: CUID }, { surveys: [CUID] }]) {
      expect(ZV3CreateSegmentBody.safeParse({ title: "Pro", filters: FILTERS, ...extra }).success).toBe(
        false
      );
    }
  });

  test("needs a title and at least one filter", () => {
    expect(issuePaths(ZV3CreateSegmentBody, { filters: FILTERS })).toContain("title");
    expect(issuePaths(ZV3CreateSegmentBody, { title: "  ", filters: FILTERS })).toContain("title");
    expect(issuePaths(ZV3CreateSegmentBody, { title: "Pro", filters: [] })).toContain("filters");
  });

  test("caps title and description at their boundary", () => {
    const at = (length: number) => "a".repeat(length);
    expect(
      ZV3CreateSegmentBody.safeParse({
        title: at(SEGMENT_TITLE_MAX_LENGTH),
        description: at(SEGMENT_DESCRIPTION_MAX_LENGTH),
        filters: FILTERS,
      }).success
    ).toBe(true);
    expect(
      issuePaths(ZV3CreateSegmentBody, { title: at(SEGMENT_TITLE_MAX_LENGTH + 1), filters: FILTERS })
    ).toContain("title");
    expect(
      issuePaths(ZV3CreateSegmentBody, {
        title: "Pro",
        description: at(SEGMENT_DESCRIPTION_MAX_LENGTH + 1),
        filters: FILTERS,
      })
    ).toContain("description");
  });

  test("refuses U+0000 in the title and description", () => {
    expect(issuePaths(ZV3CreateSegmentBody, { title: "a\u0000b", filters: FILTERS })).toContain("title");
    expect(
      issuePaths(ZV3CreateSegmentBody, { title: "Pro", description: "a\u0000b", filters: FILTERS })
    ).toContain("description");
  });

  test("caps a filter's free-form fields with the app's walk", () => {
    const long = [{ ...FILTERS[0], resource: { ...FILTERS[0].resource, value: "v".repeat(100_000) } }];
    expect(issuePaths(ZV3CreateSegmentBody, { title: "Pro", filters: long })).toContain(
      "filters.0.resource.value"
    );
  });
});

describe("unknown keys inside the filter tree (strict at every level)", () => {
  const withExtraRootKey = [
    { ...FILTERS[0], resource: { ...FILTERS[0].resource, root: { ...FILTERS[0].resource.root, extra: 1 } } },
  ];
  const nestedGroupWithExtraKey = [{ ...FILTERS[0], resource: [{ ...FILTERS[0], extra: true }] }];

  const unrecognized = (schema: z.ZodType, input: unknown) => {
    const parsed = schema.safeParse(input);
    return parsed.success
      ? []
      : parsed.error.issues
          .filter((issue) => issue.code === "unrecognized_keys")
          .map((issue) => ({ path: issue.path.join("."), keys: "keys" in issue ? issue.keys : [] }));
  };

  test("refuses an extra key in a filter's root, naming its path, on create and patch", () => {
    const expectedIssue = [{ path: "filters.0.resource.root", keys: ["extra"] }];
    expect(unrecognized(ZV3CreateSegmentBody, { title: "Pro", filters: withExtraRootKey })).toEqual(
      expectedIssue
    );
    expect(unrecognized(ZV3PatchSegmentBody, { filters: withExtraRootKey })).toEqual(expectedIssue);
  });

  test("refuses an extra key on a node of a nested group", () => {
    expect(unrecognized(ZV3PatchSegmentBody, { filters: nestedGroupWithExtraKey })).toEqual([
      { path: "filters.0.resource.0", keys: ["extra"] },
    ]);
  });

  test("still answers the shared schema's own issues first", () => {
    const badConnector = [{ ...FILTERS[0], connector: "xor", extra: 1 }];
    expect(issuePaths(ZV3CreateSegmentBody, { title: "Pro", filters: badConnector })).toContain(
      "filters.0.connector"
    );
  });

  test("keeps a tree without unknown keys as parsed", () => {
    expect(ZV3PatchSegmentBody.parse({ filters: FILTERS })).toEqual({ filters: FILTERS });
  });
});

describe("ZV3PatchSegmentBody", () => {
  test("takes an empty body", () => {
    expect(ZV3PatchSegmentBody.parse({})).toEqual({});
  });

  test("takes expectedUpdatedAt as an ISO 8601 date-time only", () => {
    expect(ZV3PatchSegmentBody.safeParse({ expectedUpdatedAt: "2026-11-20T14:12:00.000Z" }).success).toBe(
      true
    );
    expect(issuePaths(ZV3PatchSegmentBody, { expectedUpdatedAt: "yesterday" })).toContain(
      "expectedUpdatedAt"
    );
  });

  test("refuses isPrivate, surveys and unknown keys", () => {
    for (const extra of [{ isPrivate: false }, { surveys: [CUID] }, { name: "x" }]) {
      expect(ZV3PatchSegmentBody.safeParse(extra).success).toBe(false);
    }
  });

  test("refuses empty filters (a segment keeps at least one)", () => {
    expect(issuePaths(ZV3PatchSegmentBody, { filters: [] })).toContain("filters");
  });
});

describe("a survey-interaction filter naming no survey (ENG-7539)", () => {
  const emptySpecific = [
    {
      id: "lxqj7f0m3k2a9b8c7d6e5f4h",
      connector: null,
      resource: {
        id: "m3k2a9b8c7d6e5f4glxqj7f1",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveSeen" },
        value: { surveyScope: "specific", surveyIds: [], within: { amount: 30, unit: "days" } },
      },
    },
  ];

  test("passes a patch's schema, as a filter whose surveys are all hidden reads; the operation decides", () => {
    expect(ZV3PatchSegmentBody.safeParse({ filters: emptySpecific }).success).toBe(true);
  });

  test("is refused by create, which has no stored filter to keep", () => {
    expect(issuePaths(ZV3CreateSegmentBody, { title: "T", filters: emptySpecific })).toContain(
      "filters.0.resource.value"
    );
  });

  test("a patch still refuses an unknown key in it, such as the app's hiddenSurveyCount", () => {
    const [filter] = emptySpecific;
    const withCount = [
      {
        ...filter,
        resource: { ...filter.resource, value: { ...filter.resource.value, hiddenSurveyCount: 1 } },
      },
    ];
    expect(issuePaths(ZV3PatchSegmentBody, { filters: withCount })).toContain("filters.0.resource.value");
  });
});

describe("ZV3SegmentIdParams", () => {
  test("is strict and takes cuid2 ids", () => {
    expect(ZV3SegmentIdParams.safeParse({ contactDirectoryId: CUID, segmentId: CUID }).success).toBe(true);
    expect(ZV3SegmentIdParams.safeParse({ contactDirectoryId: CUID, segmentId: "Not-A-Cuid" }).success).toBe(
      false
    );
    expect(
      ZV3SegmentIdParams.safeParse({ contactDirectoryId: CUID, segmentId: CUID, extra: "x" }).success
    ).toBe(false);
  });
});
