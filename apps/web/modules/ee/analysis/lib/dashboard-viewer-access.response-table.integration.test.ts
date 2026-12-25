import { ctx, fixture, ids } from "./__mocks__/dashboard-viewer-access-integration-setup";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { getV3DashboardChartData } from "@/app/api/v3/dashboards/lib/chart-data-operations";
import { ZV3DashboardChartData } from "@/app/api/v3/dashboards/lib/resources";
import { ZV3DashboardChartDataQuery } from "@/app/api/v3/dashboards/lib/schemas";
import {
  getV3DatasetViewerAccess,
  replaceV3DatasetViewerAccess,
} from "@/app/api/v3/feedback-datasets/lib/operations";
import { type TCubeCall, cubeFake } from "@/integration/cube-fake";
import { createTestWidget } from "@/integration/dashboard-rows";
import type { TCubeViewerAccessClaim } from "@/modules/ee/dashboard-access/lib/viewer-access-claim";
import { toRowId } from "./response-table/row-id";

/**
 * A Response table shows respondents' own words, so its read is the one where a Dashboard Viewer's access
 * matters most (ENG-8564, ADR-0061). Cube is faked, but it keeps the records and applies the signed
 * `viewerAccess` claim to every load as the real one does: a step that loses the claim shows its rows here.
 */

const M = (name: string) => `FeedbackRecords.${name}`;
const COUNTRY = M("metadataCountry");

type TRecord = { id: string; response: string; country: string; text: string };
const record = (id: string, response: string, country: string): TRecord => ({
  id,
  response,
  country,
  text: `${country} says ${id}`,
});
// `shared` has a record on each side of the viewer's access: its row may show the German one alone.
const RECORDS = [
  record("a", "german", "Germany"),
  record("b", "shared", "Germany"),
  record("c", "shared", "France"),
  record("d", "french", "France"),
];

const visibleTo = ({ claims }: TCubeCall): TRecord[] => {
  const claim = claims.viewerAccess as TCubeViewerAccessClaim | undefined;
  if (!claim) return RECORDS;
  return RECORDS.filter(({ country }) =>
    claim.conditions.every(({ member, values }) => member === COUNTRY && values.includes(country))
  );
};

const answer = (call: TCubeCall) => {
  const records = visibleTo(call);
  if (!call.query.dimensions?.includes(M("id"))) {
    return [...new Set(records.map(({ response }) => response))].map((id) => ({ [M("responseId")]: id }));
  }
  return records.map(({ id, response, text }) => ({
    [M("id")]: id,
    [M("responseId")]: response,
    [M("fieldId")]: "q_text",
    [M("valueText")]: text,
  }));
};

let tableId: string;

const read = async (userId: string, query: Record<string, string> = {}) => {
  const response = await getV3DashboardChartData({
    dashboardId: ids.dashboard,
    chartId: tableId,
    query: ZV3DashboardChartDataQuery.parse(query),
    ...ctx(userId),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return ZV3DashboardChartData.parse(((await response.json()) as { data: unknown }).data);
};

beforeAll(async () => {
  const key = await prisma.memberAttributeKey.create({
    data: { organizationId: fixture.organizationId, key: "country", label: "Country" },
  });
  const owner = ctx(fixture.users.owner);
  const current = await getV3DatasetViewerAccess({ datasetId: fixture.datasetId, ...owner });
  const { updatedAt } = ((await current.json()) as { data: { updatedAt: string } }).data;
  const replaced = await replaceV3DatasetViewerAccess({
    datasetId: fixture.datasetId,
    body: {
      join: "all",
      conditions: [{ field: COUNTRY, attributeKeyId: key.id }],
      expectedUpdatedAt: updatedAt,
    },
    ...owner,
  });
  if (!replaced.ok) throw new Error(`access was not saved: ${replaced.status}`);
  await prisma.memberAttributeValue.create({
    data: {
      attributeKeyId: key.id,
      userId: ids.viewer,
      organizationId: fixture.organizationId,
      value: "Germany",
      normalizedValue: "germany",
    },
  });

  const chart = await prisma.chart.create({
    data: {
      name: "Comments",
      type: "response_table",
      workspaceId: fixture.workspaceId,
      feedbackDirectoryId: fixture.datasetId,
      query: {
        columns: [
          { id: "comment", type: "answer", answerType: "text", questionIds: ["q_text"], label: "Comment" },
        ],
      },
      config: {},
    },
  });
  tableId = chart.id;
  await createTestWidget({
    data: { dashboardId: ids.dashboard, chartId: tableId, layout: { x: 0, y: 3, w: 8, h: 4 }, order: 1 },
  });
}, 120_000);

beforeEach(() => {
  cubeFake.respond = answer;
});

/** What the table calls those responses: never their own ids. */
const rowIds = (...responses: string[]) => responses.map((id) => toRowId(fixture.datasetId, id));

describe("a Response table read by a Dashboard Viewer", () => {
  test("shows no response and no record outside their access", async () => {
    const data = await read(ids.viewer);

    expect(data.table?.rowIds).toEqual(rowIds("german", "shared"));
    expect(data.rows).toEqual([{ comment: "Germany says a" }, { comment: "Germany says b" }]);
    expect(JSON.stringify(data)).not.toContain("France");
  });

  test("signs the access into both steps, whatever order they ask for", async () => {
    await read(ids.viewer);
    expect(cubeFake.calls).toHaveLength(2);
    for (const { claims } of cubeFake.calls) {
      expect(claims.viewerAccess).toMatchObject({ conditions: [{ member: COUNTRY, values: ["Germany"] }] });
      expect(claims.tenantId).toBe(fixture.datasetId);
    }
    // Responses are chosen under the dashboard's locked filter; the row is then read whole.
    expect(cubeFake.calls[0].query.filters).toContainEqual(
      expect.objectContaining({ member: M("sourceName"), values: ["Web"] })
    );
  });

  test("shows a viewer without the attribute nothing, and a member every response", async () => {
    expect((await read(ids.manageViewer)).rows).toEqual([]);
    expect((await read(fixture.users.owner)).table?.rowIds).toEqual(rowIds("german", "shared", "french"));
  });
});
