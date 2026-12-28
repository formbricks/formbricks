import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TChartQuery } from "@formbricks/types/analysis";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { cubeFake, resetCubeFake } from "@/integration/cube-fake";
import { createTestDashboard } from "@/integration/dashboard-rows";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import {
  type TMemoryRecord,
  runMemoryDimensionQuery,
} from "@/modules/ee/analysis/dashboards/lib/cube-memory-test-utils";
import {
  type TFilterSpec,
  toRequestFilters,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filter-rules";
import {
  type TDashboardFilter,
  type TLockedDashboardFilter,
} from "@/modules/ee/analysis/dashboards/lib/dashboard-filters";
import { getV3DashboardChartData } from "../chart-data-operations";
import { listV3DashboardFilterValues } from "../filter-values-operations";
import { ZV3DashboardChartData, ZV3DashboardFilterValues } from "../resources";
import { ZV3DashboardChartDataQuery, ZV3DashboardFilterValuesQuery } from "../schemas";

/**
 * Dashboard filters and the dashboard-bound reads (ENG-6898, ENG-6900, ENG-6904, ENG-6927) against real
 * PostgreSQL and SpiceDB, with Cube faked at its client boundary. Value lists are answered from in-memory
 * records with Cube's filter semantics, so "the list equals what the charts let through" is checked on
 * real rows, not on the shape of a query.
 */

vi.mock("@cubejs-client/core", async (importOriginal) =>
  (await import("@/integration/cube-fake")).fakeCubeModule(await importOriginal())
);
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsDashboardsEnabled: vi.fn().mockResolvedValue(true),
}));

export const SOURCE = "FeedbackRecords.sourceName";
export const LANGUAGE = "FeedbackRecords.language";
export const COUNTRY = "FeedbackRecords.metadataCountry";
// A categorical field with a value lookup: only those, and embedded data, pick from a list (D1).
export const ACCOUNT = "FeedbackRecords.fieldLabel";
export const FREE_TEXT = "FeedbackRecords.valueText";
export const COLLECTED_AT = "FeedbackRecords.collectedAt";

export let fixture: TDashboardsFixture;
export let secondDatasetId = "";
export let unreadableDatasetId = "";

export const filterId = (n: number) => `clfi${String(n).padStart(21, "0")}`;
/** A filter an editor locks on the dashboard, saved with its values. */
export const filterOf = (
  n: number,
  field: string,
  operator: TDashboardFilter["operator"] = "equals",
  values: string[] = ["en"]
): TLockedDashboardFilter => ({
  id: filterId(n),
  field,
  operator,
  label: `Filter ${n}`,
  values,
});

/** A read's own filters as query parameters: `filter[f1]=<operator>:<field>` and `picks[f1]=<value>`, … */
export const requestFilters = (specs: TFilterSpec[]): Record<string, string | string[]> => {
  const { rules, picks } = toRequestFilters(specs);
  return {
    ...Object.fromEntries(Object.entries(rules).map(([id, rule]) => [`filter[${id}]`, rule])),
    ...Object.fromEntries(Object.entries(picks).map(([id, values]) => [`picks[${id}]`, values])),
  };
};

export const ctx = (userId?: string) => ({
  authentication: sessionOf(userId ?? fixture.users.editor),
  requestId: "req",
  instance: "/api/v3/dashboards",
});

export const readData = (
  dashboardId: string,
  chartId: string,
  params: Record<string, string | string[]> = {},
  userId?: string
) =>
  getV3DashboardChartData({
    dashboardId,
    chartId,
    query: ZV3DashboardChartDataQuery.parse(params),
    ...ctx(userId),
  });

export const readValues = (
  dashboardId: string,
  id: string,
  params: Record<string, string | string[]> = {},
  userId?: string
) =>
  listV3DashboardFilterValues({
    dashboardId,
    filterId: id,
    query: ZV3DashboardFilterValuesQuery.parse(params),
    ...ctx(userId),
  });

export const dataOf = async (response: Response) => ZV3DashboardChartData.parse((await response.json()).data);
export const valuesOf = async (response: Response) =>
  ZV3DashboardFilterValues.parse((await response.json()).data).values.map((v) => v.value);

/** Records per Feedback Dataset, answering value-list queries the way Cube would. */
export let records: Record<string, TMemoryRecord[]> = {};
export const answerFromRecords = () => {
  cubeFake.respond = ({ claims, query }) =>
    (query.measures ?? []).length === 0
      ? runMemoryDimensionQuery(records[String(claims.tenantId)] ?? [], query as TChartQuery)
      : [];
};

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  const second = await prisma.feedbackDirectory.create({
    data: {
      name: "Second dataset",
      organizationId: fixture.organizationId,
      workspaces: { create: { workspaceId: fixture.workspaceId } },
    },
  });
  secondDatasetId = second.id;
  unreadableDatasetId = fixture.unassignedDatasetId;
  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

beforeEach(() => {
  resetCubeFake();
  records = {};
});

afterEach(() => resetCubeFake());

let sequence = 0;
/** A number no other row of this file carries, for names that must differ. */
export const nextSequence = () => ++sequence;

export const createChart = (query: TChartQuery, datasetId = fixture.datasetId) =>
  prisma.chart.create({
    data: {
      name: `Chart ${nextSequence()}`,
      type: "bar",
      workspaceId: fixture.workspaceId,
      feedbackDirectoryId: datasetId,
      query,
      config: {},
    },
    select: { id: true },
  });

/** A dashboard holding `charts` side by side, with `filters` locked on it. */
export const createDashboard = async (chartIds: string[], filters: TLockedDashboardFilter[] = []) =>
  createTestDashboard({
    data: {
      name: `Board ${nextSequence()}`,
      workspaceId: fixture.workspaceId,
      filters,
      widgets: {
        create: chartIds.map((chartId, order) => ({
          chartId,
          layout: { x: (order % 3) * 4, y: Math.floor(order / 3) * 4, w: 4, h: 4 },
          order,
        })),
      },
    },
    select: { id: true, updatedAt: true },
  });
