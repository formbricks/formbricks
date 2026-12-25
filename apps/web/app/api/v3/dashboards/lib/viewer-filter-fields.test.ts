import { describe, expect, test, vi } from "vitest";
import type { TDashboardsAccessContext } from "@/app/api/v3/lib/dashboards-access";
import type { TDashboardChartsRow } from "./service";
import {
  getGroupedEmbeddedFields,
  mayFilterBy,
  refuseUngroupedFieldsForViewer,
} from "./viewer-filter-fields";

vi.mock("server-only", () => ({}));

const REGION = "FeedbackRecords.ed_region_0a1b2c3d";
const PLAN = "FeedbackRecords.ed_plan_4e5f6a7b";
const SOURCE = "FeedbackRecords.sourceName";

const widgets = (...queries: unknown[]) =>
  queries.map((query) => ({ chart: { query } })) as unknown as TDashboardChartsRow["widgets"];
const viewer = { asDashboardViewer: true } as TDashboardsAccessContext;
const member = {} as TDashboardsAccessContext;
const ctx = { requestId: "req", instance: "/i" };

describe("getGroupedEmbeddedFields", () => {
  test("is the embedded-data fields every chart groups by or lists, and nothing else", () => {
    expect(
      getGroupedEmbeddedFields(
        widgets(
          { measures: ["FeedbackRecords.count"], dimensions: [REGION, SOURCE] },
          { dimensions: [REGION] },
          { measures: ["FeedbackRecords.count"] },
          // A Response table shows a key as a column, which is as public to a viewer as a group.
          {
            columns: [
              { id: "plan", type: "field", field: PLAN },
              { id: "source", type: "field", field: "FeedbackRecords.collectedAt" },
              { id: "text", type: "answer", answerType: "text", questionIds: ["q"], label: "Comment" },
            ],
          },
          null
        )
      )
    ).toEqual(new Set([REGION, PLAN]));
  });
});

describe("mayFilterBy", () => {
  const grouped = new Set([REGION]);

  test("lets a Dashboard viewer filter by a catalog field or a grouped key, not another key", () => {
    expect(mayFilterBy(viewer, SOURCE, grouped)).toBe(true);
    expect(mayFilterBy(viewer, REGION, grouped)).toBe(true);
    expect(mayFilterBy(viewer, PLAN, grouped)).toBe(false);
  });

  test("lets anyone else filter by any key", () => {
    expect(mayFilterBy(member, PLAN, grouped)).toBe(true);
  });
});

describe("refuseUngroupedFieldsForViewer", () => {
  const board = { widgets: widgets({ dimensions: [REGION] }), openFilters: [] };
  const is = (field: string) => ({ field, operator: "equals" as const });

  test("refuses a Dashboard viewer naming a key no chart groups by, with the plain 403", async () => {
    const refused = refuseUngroupedFieldsForViewer(viewer, [is(REGION), is(PLAN)], board, ctx);
    expect(refused?.status).toBe(403);
    expect(await refused?.json()).toMatchObject({ code: "forbidden" });
  });

  test("allows grouped keys and catalog fields, and anyone who is not a viewer", () => {
    expect(refuseUngroupedFieldsForViewer(viewer, [is(REGION), is(SOURCE)], board, ctx)).toBeNull();
    expect(refuseUngroupedFieldsForViewer(member, [is(PLAN)], board, ctx)).toBeNull();
  });

  test("allows a key an Open filter pins, with that filter's operator only (ENG-8563)", () => {
    const pinned = {
      ...board,
      openFilters: [{ id: "clof000000000000000000001", ...is(PLAN), label: "Plan", values: [] }],
    };
    expect(refuseUngroupedFieldsForViewer(viewer, [is(PLAN)], pinned, ctx)).toBeNull();
    expect(
      refuseUngroupedFieldsForViewer(viewer, [{ field: PLAN, operator: "contains" }], pinned, ctx)?.status
    ).toBe(403);
    expect(
      refuseUngroupedFieldsForViewer(viewer, [is("FeedbackRecords.ed_email_9a8b7c6d")], pinned, ctx)?.status
    ).toBe(403);
  });
});
