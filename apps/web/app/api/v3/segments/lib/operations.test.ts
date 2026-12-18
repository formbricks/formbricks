import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { requireV3ContactDirectoryContents } from "@/app/api/v3/lib/contact-directory-contents";
import { resolveV3VisibleSurveyWhere } from "@/app/api/v3/surveys/visibility-context";
import { listV3Segments } from "./operations";

vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

vi.mock("@formbricks/database", () => ({
  prisma: {
    segment: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    survey: { findMany: vi.fn() },
  },
}));
// The gate (any linked workspace, licence after auth) is proven by
// `contact-directories/lib/contents.integration.test.ts`; here it is the seam.
vi.mock("@/app/api/v3/lib/contact-directory-contents", () => ({
  requireV3ContactDirectoryContents: vi.fn(),
}));
vi.mock("@/app/api/v3/surveys/visibility-context", () => ({ resolveV3VisibleSurveyWhere: vi.fn() }));

const workspaceId = "clws0000000000000000000001";
const otherReadableWorkspaceId = "clws0000000000000000000002";
const organizationId = "clorg000000000000000000001";
const directoryId = "cldir000000000000000000001";
const visibleSurveyWhere = { visibility: "workspace" };

const segmentRow = (id: string, title: string, updatedAt: string) => ({
  id,
  title,
  description: "VIPs",
  isPrivate: false,
  filters: [],
  workspaceId,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date(updatedAt),
  surveys: [
    { id: "clsv0000000000000000000001", name: "Live", status: "inProgress" },
    { id: "clsv0000000000000000000002", name: "Done", status: "completed" },
  ],
});

const call = (entries: [string, string][] = []) =>
  listV3Segments({
    contactDirectoryId: directoryId,
    searchParams: new URLSearchParams(entries),
    authentication: null,
    requestId: "req_1",
    instance: "/api/v3/segments",
  });

describe("listV3Segments", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireV3ContactDirectoryContents).mockResolvedValue({
      contactDirectoryId: directoryId,
      organizationId,
      matchingKey: "email",
      workspaceIds: [workspaceId, otherReadableWorkspaceId],
    });
    vi.mocked(resolveV3VisibleSurveyWhere).mockResolvedValue(visibleSurveyWhere as never);
    vi.mocked(prisma.segment.count).mockResolvedValue(2);
  });

  test("excludes private segments, scopes survey refs by visibility, and serializes the table shape", async () => {
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      segmentRow("clsg0000000000000000000002", "Beta", "2026-03-01T00:00:00.000Z"),
      segmentRow("clsg0000000000000000000001", "Alpha", "2026-02-01T00:00:00.000Z"),
    ] as never);

    const response = await call([
      ["limit", "1"],
      ["filter[title][contains]", "50%"],
      ["includeTotalCount", "true"],
    ]);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual([
      {
        id: "clsg0000000000000000000002",
        title: "Beta",
        description: "VIPs",
        isPrivate: false,
        filters: [],
        surveys: ["clsv0000000000000000000001", "clsv0000000000000000000002"],
        activeSurveys: [{ id: "clsv0000000000000000000001", name: "Live" }],
        inactiveSurveys: [{ id: "clsv0000000000000000000002", name: "Done" }],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
    expect(body.meta).toEqual({ limit: 1, nextCursor: expect.any(String), totalCount: 2 });

    const args = vi.mocked(prisma.segment.findMany).mock.calls[0][0];
    // Decision 24: the directory's shared segments, whichever workspace made them.
    const where = {
      directoryId,
      isPrivate: false,
      title: { contains: String.raw`50\%`, mode: "insensitive" },
    };
    expect(args?.where).toEqual(where);
    expect(args?.orderBy).toEqual([{ updatedAt: "desc" }, { id: "desc" }]);
    expect(args?.take).toBe(2);
    // Only surveys of the linked workspaces the caller can read, through its visibility clause: a shared
    // segment's surveys in other workspaces never leave the server.
    expect((args!.select as { surveys: { where: unknown } }).surveys.where).toEqual({
      workspaceId: { in: [workspaceId, otherReadableWorkspaceId] },
      AND: [visibleSurveyWhere],
    });
    expect(resolveV3VisibleSurveyWhere).toHaveBeenCalledWith(null, organizationId);
    expect(prisma.segment.count).toHaveBeenCalledWith({ where });
  });

  test("takes survey ids the caller cannot see out of survey-interaction filters", async () => {
    const visibleId = "clsv0000000000000000000001";
    const hiddenId = "clsv0000000000000000000009";
    const interaction = (id: string, surveyIds: string[]) => ({
      id,
      connector: null,
      resource: {
        id: `${id}-f`,
        root: { type: "surveyInteraction" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 7, unit: "days" } },
        qualifier: { operator: "responded" },
      },
    });
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      {
        ...segmentRow("clsg0000000000000000000001", "Alpha", "2026-02-01T00:00:00.000Z"),
        filters: [
          interaction("a", [visibleId, hiddenId]),
          { id: "g", connector: "and", resource: [interaction("b", [hiddenId])] },
        ],
      },
    ] as never);
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: visibleId }] as never);

    const body = await (await call()).json();

    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [visibleId, hiddenId] },
        OR: [
          {
            AND: [{ workspaceId: { in: [workspaceId, otherReadableWorkspaceId] } }, visibleSurveyWhere],
          },
          {
            AND: [
              {
                workspaceId: { notIn: [workspaceId, otherReadableWorkspaceId] },
                workspace: { contactDirectoryId: directoryId },
              },
              visibleSurveyWhere,
            ],
          },
        ],
      },
      select: { id: true },
    });
    const [filter, group] = body.data[0].filters;
    expect(filter.resource.value.surveyIds).toEqual([visibleId]);
    expect(group.resource[0].resource.value.surveyIds).toEqual([]);
    expect(JSON.stringify(body)).not.toContain(hiddenId);
  });

  test("pages by title with a keyset on (title, id)", async () => {
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      segmentRow("clsg0000000000000000000001", "Alpha", "2026-02-01T00:00:00.000Z"),
      segmentRow("clsg0000000000000000000002", "Beta", "2026-03-01T00:00:00.000Z"),
    ] as never);
    const first = await (
      await call([
        ["sortBy", "title"],
        ["limit", "1"],
      ])
    ).json();
    expect(vi.mocked(prisma.segment.findMany).mock.calls[0][0]?.orderBy).toEqual([
      { title: "asc" },
      { id: "asc" },
    ]);

    vi.mocked(prisma.segment.findMany).mockClear();
    vi.mocked(prisma.segment.findMany).mockResolvedValue([] as never);
    await call([
      ["sortBy", "title"],
      ["limit", "1"],
      ["cursor", first.meta.nextCursor],
    ]);

    expect(vi.mocked(prisma.segment.findMany).mock.calls[0][0]?.where).toEqual({
      AND: [
        { directoryId, isPrivate: false },
        { OR: [{ title: { gt: "Alpha" } }, { title: "Alpha", id: { gt: "clsg0000000000000000000001" } }] },
      ],
    });
  });

  // Decision 24: a segment belongs to its directory. The workspace that made it (or `null` once that
  // workspace is gone) is never part of the response.
  test("answers without a workspaceId, whichever workspace made the segment", async () => {
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      segmentRow("clsg0000000000000000000001", "Alpha", "2026-02-01T00:00:00.000Z"),
      { ...segmentRow("clsg0000000000000000000002", "Beta", "2026-02-01T00:00:00.000Z"), workspaceId: null },
    ] as never);

    const body = await (await call()).json();

    expect(body.data).toHaveLength(2);
    for (const segment of body.data) expect(segment).not.toHaveProperty("workspaceId");
  });

  test("re-reads a title too long for the cursor from its segment, in the same directory", async () => {
    const longTitle = "A".repeat(2000);
    vi.mocked(prisma.segment.findMany).mockResolvedValue([
      segmentRow("clsg0000000000000000000001", longTitle, "2026-02-01T00:00:00.000Z"),
      segmentRow("clsg0000000000000000000002", "Beta", "2026-03-01T00:00:00.000Z"),
    ] as never);
    const first = await (
      await call([
        ["sortBy", "title"],
        ["limit", "1"],
      ])
    ).json();

    vi.mocked(prisma.segment.findMany).mockClear();
    vi.mocked(prisma.segment.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.segment.findFirst).mockResolvedValue({ title: longTitle } as never);
    const next = await call([
      ["sortBy", "title"],
      ["limit", "1"],
      ["cursor", first.meta.nextCursor],
    ]);

    expect(next.status).toBe(200);
    expect(vi.mocked(prisma.segment.findFirst).mock.calls[0][0]?.where).toEqual({
      id: "clsg0000000000000000000001",
      directoryId,
    });
    expect(vi.mocked(prisma.segment.findMany).mock.calls[0][0]?.where).toEqual({
      AND: [
        { directoryId, isPrivate: false },
        {
          OR: [{ title: { gt: longTitle } }, { title: longTitle, id: { gt: "clsg0000000000000000000001" } }],
        },
      ],
    });

    vi.mocked(prisma.segment.findFirst).mockResolvedValue(null);
    const gone = await call([
      ["sortBy", "title"],
      ["limit", "1"],
      ["cursor", first.meta.nextCursor],
    ]);
    expect(gone.status).toBe(400);
  });

  test("skips the count when includeTotalCount=false", async () => {
    vi.mocked(prisma.segment.findMany).mockResolvedValue([] as never);
    const body = await (await call([["includeTotalCount", "false"]])).json();
    expect(body.meta).toEqual({ limit: 50, nextCursor: null, totalCount: null });
    expect(prisma.segment.count).not.toHaveBeenCalled();
  });

  test("returns the auth response untouched when access is denied", async () => {
    const denied = new Response(null, { status: 403 });
    vi.mocked(requireV3ContactDirectoryContents).mockResolvedValue(denied);
    expect(await call()).toBe(denied);
    expect(requireV3ContactDirectoryContents).toHaveBeenCalledWith(
      null,
      directoryId,
      "read",
      "req_1",
      "/api/v3/segments"
    );
    expect(prisma.segment.findMany).not.toHaveBeenCalled();
  });

  test("400 on an unknown parameter, before authorization", async () => {
    expect((await call([["isPrivate", "true"]])).status).toBe(400);
    expect((await call([["workspaceId", workspaceId]])).status).toBe(400);
    expect(requireV3ContactDirectoryContents).not.toHaveBeenCalled();
  });
});
