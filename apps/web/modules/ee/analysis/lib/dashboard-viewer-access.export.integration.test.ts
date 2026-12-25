import { ctx, fixture, ids } from "./__mocks__/dashboard-viewer-access-integration-setup";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import * as xlsx from "xlsx";
import { prisma } from "@formbricks/database";
import { holdChartQuerySlot } from "@/app/api/v3/charts/lib/query-run";
import { exportV3Dashboard } from "@/app/api/v3/dashboards/lib/export-operations";
import { ZV3DashboardExportQuery } from "@/app/api/v3/dashboards/lib/schemas";
import {
  getV3DatasetViewerAccess,
  replaceV3DatasetViewerAccess,
} from "@/app/api/v3/feedback-datasets/lib/operations";
import { problemTooManyRequests } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { type TCubeCall, cubeFake } from "@/integration/cube-fake";
import { createTestWidget } from "@/integration/dashboard-rows";
import { createBusyRetry } from "@/modules/ee/analysis/dashboards/export/busy-retry";
import { MAX_EXPORTED_RESPONSES } from "@/modules/ee/analysis/dashboards/export/limits";
import type { TCubeViewerAccessClaim } from "@/modules/ee/dashboard-access/lib/viewer-access-claim";

vi.mock("@/modules/ee/analysis/dashboards/export/busy-retry", { spy: true });
vi.mock("@/app/api/v3/charts/lib/query-run", { spy: true });

/**
 * A download leaves the app with respondents' answers in it, so it may hold only what its reader's own
 * dashboard shows (ENG-8568, ADR-0061). Cube is faked, but it keeps the records and applies the signed
 * `viewerAccess` claim to every load as the real one does: a step that loses the claim shows its rows here.
 */

const M = (name: string) => `FeedbackRecords.${name}`;
const COUNTRY = M("metadataCountry");

type TRecord = { id: string; country: string; text: string };
const RECORDS: TRecord[] = [
  { id: "german", country: "Germany", text: "Germany says =1+1" },
  { id: "french", country: "France", text: "France says hello" },
];
let records = RECORDS;
let isBarChartFailing = false;

const visibleTo = ({ claims }: TCubeCall): TRecord[] => {
  const claim = claims.viewerAccess as TCubeViewerAccessClaim | undefined;
  return claim
    ? records.filter(({ country }) =>
        claim.conditions.every(({ member, values }) => member === COUNTRY && values.includes(country))
      )
    : records;
};

/** The ids a query is held to, for the step that reads the rows of the responses already chosen. */
const chosenIds = ({ query }: TCubeCall): Set<string> | null => {
  const filter = query.filters?.find(
    (candidate) => "member" in candidate && candidate.member === M("responseId")
  );
  return filter && "values" in filter && filter.values ? new Set(filter.values) : null;
};

const answer = (call: TCubeCall) => {
  const { dimensions = [], measures = [], limit, offset = 0 } = call.query;
  const visible = visibleTo(call);
  if (measures.includes(M("uniqueResponses"))) return [{ [M("uniqueResponses")]: String(visible.length) }];
  if (dimensions.includes(M("id"))) {
    const chosen = chosenIds(call);
    return visible
      .filter(({ id }) => !chosen || chosen.has(id))
      .map(({ id, text }) => ({
        [M("id")]: id,
        [M("responseId")]: id,
        [M("fieldId")]: "q_text",
        [M("valueText")]: text,
      }));
  }
  if (dimensions.includes(M("responseId"))) {
    return visible
      .slice(offset, offset + (limit ?? visible.length))
      .map(({ id }) => ({ [M("responseId")]: id }));
  }
  if (isBarChartFailing) throw new Error("relation secret_table does not exist");
  return [{ [M("count")]: String(visible.length) }];
};

const download = async (
  userId: string,
  {
    query = {},
    viewAs,
    auditLog,
    signal = new AbortController().signal,
  }: { query?: Record<string, string>; viewAs?: string; auditLog?: TV3AuditLog; signal?: AbortSignal } = {}
) =>
  exportV3Dashboard({
    dashboardId: ids.dashboard,
    query: ZV3DashboardExportQuery.parse(query),
    viewAs,
    auditLog,
    signal,
    ...ctx(userId),
  });

/** The file's sheets as rows of cells, by name. */
const sheetsOf = async (response: Response): Promise<Record<string, unknown[][]>> => {
  expect(response.status, response.status === 200 ? "" : await response.clone().text()).toBe(200);
  const book = xlsx.read(Buffer.from(await response.arrayBuffer()), { type: "buffer" });
  return Object.fromEntries(
    book.SheetNames.map((name) => [name, xlsx.utils.sheet_to_json(book.Sheets[name], { header: 1 })])
  );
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
  await createTestWidget({
    data: { dashboardId: ids.dashboard, chartId: chart.id, layout: { x: 0, y: 3, w: 8, h: 4 }, order: 1 },
  });
}, 120_000);

beforeEach(() => {
  records = RECORDS;
  isBarChartFailing = false;
  cubeFake.respond = answer;
});

afterEach(() => {
  vi.mocked(createBusyRetry).mockReset();
});

describe("a dashboard's download", () => {
  test("holds every chart in page order, with text that looks like a formula as text", async () => {
    const response = await download(fixture.users.owner);
    expect(response.headers.get("Content-Disposition")).toContain(`filename="Visit NPS.xlsx"`);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const sheets = await sheetsOf(response);
    expect(Object.keys(sheets).slice(1)).toEqual(["Responses", "Comments"]);
    expect(sheets.Responses.at(-1)).toEqual([2]);
    expect(sheets.Comments.slice(-3)).toEqual([["Comment"], ["Germany says =1+1"], ["France says hello"]]);
  });

  test("a Dashboard Viewer's holds nothing outside their access, and every query carries it", async () => {
    const sheets = await sheetsOf(await download(ids.viewer));

    expect(sheets.Responses.at(-1)).toEqual([1]);
    expect(sheets.Comments.at(-1)).toEqual(["Germany says =1+1"]);
    expect(JSON.stringify(sheets)).not.toContain("France");
    expect(cubeFake.calls.length).toBeGreaterThan(2);
    for (const { claims } of cubeFake.calls) {
      expect(claims.viewerAccess).toMatchObject({ conditions: [{ member: COUNTRY, values: ["Germany"] }] });
    }
  });

  test("an Owner viewing the dashboard as that member downloads what the member sees", async () => {
    const auditLog = {} as TV3AuditLog;
    const sheets = await sheetsOf(await download(fixture.users.owner, { viewAs: ids.viewer, auditLog }));

    expect(JSON.stringify(sheets)).not.toContain("France");
    expect(auditLog).toMatchObject({
      organizationId: fixture.organizationId,
      targetId: ids.dashboard,
      newObject: { workspaceId: fixture.workspaceId, chartCount: 2, viewedAsUserId: ids.viewer },
    });
  });

  test("a chart that fails says so without naming the failure's internals, and the rest is there", async () => {
    isBarChartFailing = true;
    const sheets = await sheetsOf(await download(fixture.users.owner));

    expect(JSON.stringify(sheets.Responses)).toContain("could not be run");
    expect(JSON.stringify(sheets)).not.toContain("secret_table");
    expect(sheets.Comments.at(-1)).toEqual(["France says hello"]);
  });

  test("stops at the most responses a table may hold, and says how many there are", async () => {
    records = Array.from({ length: MAX_EXPORTED_RESPONSES + 3 }, (_, index) => ({
      id: `r${index}`,
      country: "Germany",
      text: `Comment ${index}`,
    }));
    const { Comments } = await sheetsOf(await download(fixture.users.owner));
    const header = Comments.findIndex(([cell]) => cell === "Comment");

    expect(Comments.length - header - 1).toBe(MAX_EXPORTED_RESPONSES);
    // Under Vitest the message keeps its placeholders (see `createIcuTranslate`).
    expect(header).toBe(3);
  }, 30_000);

  test("a table that never gets a query slot says so on its sheet, like any chart that failed", async () => {
    // No waiting in a test: the first refusal is the last one.
    vi.mocked(createBusyRetry).mockReturnValue((run) => run());
    const refused = problemTooManyRequests("req", "At most 20 of these can run at once.", 1);
    vi.mocked(holdChartQuerySlot).mockResolvedValueOnce({ refused });

    const sheets = await sheetsOf(await download(fixture.users.owner));
    expect(sheets.Comments.at(-1)).toEqual(["At most 20 of these can run at once."]);
    expect(sheets.Responses.at(-1)).toEqual([2]);
  });

  test("stops reading once the person has left", async () => {
    const response = await download(fixture.users.owner, { signal: AbortSignal.abort() });
    expect(response.status).toBe(499);
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("is refused to a member of no team and to another organization, and audited with no more than the dashboard", async () => {
    for (const userId of [ids.ungrantedViewer, ids.foreignViewer]) {
      const auditLog = {} as TV3AuditLog;
      expect((await download(userId, { auditLog })).status).toBe(403);
      expect(auditLog).toEqual({ targetId: ids.dashboard });
    }
    expect(cubeFake.calls).toHaveLength(0);
  });

  test("refuses a viewer who asks to see it as someone else", async () => {
    expect((await download(ids.viewer, { viewAs: fixture.users.owner })).status).toBe(403);
  });

  test("refuses a date range or filter once, before any chart is read", async () => {
    const dates = await download(fixture.users.owner, { query: { from: "2026-12-25", to: "2026-12-01" } });
    const filter = await download(fixture.users.owner, {
      query: { "filter[f1]": "FeedbackRecords.nothing:equals", "picks[f1]": "x" },
    });
    expect([dates.status, filter.status]).toEqual([422, 422]);
    expect(cubeFake.calls).toHaveLength(0);
  });
});
