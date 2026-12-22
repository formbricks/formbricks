import "./__mocks__/segments-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TBaseFilters, TSegment } from "@formbricks/types/segment";
import { getWorkspaceContactDirectory } from "@/modules/ee/contacts/lib/contact-directory";
import {
  ALL_SEGMENT_SURVEY_REFS,
  getRestrictedSurveyIds,
  getVisibleFilterSurveyIds,
  redactSegmentsForViewer,
  redactSurveySegmentForViewer,
} from "./segments";

describe("what a viewer reads of a segment's survey filters (ENG-7539)", () => {
  const VISIBLE = "clvisible0000000000000001";
  const HIDDEN = "clhidden00000000000000001";
  const WORKSPACE = "clworkspace00000000000001";
  const DIRECTORY = "cldirectory0000000000001";
  const visibleWhere = { OR: [{ visibility: "workspace" }] } as Prisma.SurveyWhereInput;
  const rule = (surveyIds: string[]): TBaseFilters => [
    {
      id: "clfilter0000000000000001",
      connector: null,
      resource: {
        id: "clresource00000000000001",
        root: { type: "surveyInteraction" },
        qualifier: { operator: "haveCompleted" },
        value: { surveyScope: "specific", surveyIds, within: { amount: 30, unit: "days" } },
      },
    },
  ];
  const valueOf = (filters: TBaseFilters) =>
    (filters[0].resource as { value: Record<string, unknown> }).value;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: VISIBLE }] as never);
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({
      id: DIRECTORY,
      matchingKey: "email",
    } as never);
  });

  test("keeps the surveys the viewer sees and counts the rest on the rule", async () => {
    const [segment] = await redactSegmentsForViewer([{ id: "s", filters: rule([VISIBLE, HIDDEN]) }], {
      workspaceId: WORKSPACE,
      visibleSurveyWhere: visibleWhere,
    });

    expect(valueOf(segment.filters)).toEqual(
      expect.objectContaining({ surveyIds: [VISIBLE], hiddenSurveyCount: 1 })
    );
  });

  test("leaves a rule whose surveys are all visible without a count", async () => {
    const [segment] = await redactSegmentsForViewer([{ id: "s", filters: rule([VISIBLE]) }], {
      workspaceId: WORKSPACE,
      directoryId: DIRECTORY,
      visibleSurveyWhere: visibleWhere,
    });

    expect(valueOf(segment.filters)).not.toHaveProperty("hiddenSurveyCount");
    expect(getWorkspaceContactDirectory).not.toHaveBeenCalled();
  });

  test("reads nothing for a viewer who sees every survey", async () => {
    const segments = [{ id: "s", filters: rule([HIDDEN]) }];

    await expect(
      redactSegmentsForViewer(segments, {
        workspaceId: WORKSPACE,
        visibleSurveyWhere: ALL_SEGMENT_SURVEY_REFS,
      })
    ).resolves.toBe(segments);
    expect(prisma.survey.findMany).not.toHaveBeenCalled();
  });

  test("redacts the segment a survey is targeted with, and leaves a survey without one alone", async () => {
    const survey = { id: "survey", segment: { filters: rule([HIDDEN]) } as unknown as TSegment };
    const redacted = await redactSurveySegmentForViewer(survey, {
      workspaceId: WORKSPACE,
      visibleSurveyWhere: visibleWhere,
    });

    expect(valueOf(redacted.segment.filters)).toEqual(
      expect.objectContaining({ surveyIds: [], hiddenSurveyCount: 1 })
    );
    const none = { id: "survey", segment: null };
    await expect(
      redactSurveySegmentForViewer(none, { workspaceId: WORKSPACE, visibleSurveyWhere: visibleWhere })
    ).resolves.toBe(none);
  });

  // A Restricted survey of a sibling workspace the viewer can't see must not stay in what they read.
  test("keeps another workspace's survey on the same directory only if the viewer may see it, in one query", async () => {
    await getVisibleFilterSurveyIds([VISIBLE, HIDDEN, VISIBLE, "not an id"], {
      workspaceIds: [WORKSPACE],
      directoryId: DIRECTORY,
      visibleSurveyWhere: visibleWhere,
    });

    expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [VISIBLE, HIDDEN] },
        OR: [
          { AND: [{ workspaceId: { in: [WORKSPACE] } }, visibleWhere] },
          {
            AND: [
              { workspaceId: { notIn: [WORKSPACE] }, workspace: { contactDirectoryId: DIRECTORY } },
              visibleWhere,
            ],
          },
        ],
      },
      select: { id: true },
    });
  });

  test("reads no other workspace's survey when the workspace has no directory", async () => {
    await getVisibleFilterSurveyIds([VISIBLE], {
      workspaceIds: [WORKSPACE],
      directoryId: null,
      visibleSurveyWhere: visibleWhere,
    });

    expect(vi.mocked(prisma.survey.findMany).mock.calls[0][0]?.where?.OR).toEqual([
      { AND: [{ workspaceId: { in: [WORKSPACE] } }, visibleWhere] },
    ]);
  });

  test("names the Restricted surveys among the ids, by their stored visibility, in the caller's scope", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([{ id: HIDDEN }] as never);
    const scope = { workspaceIds: ["clworkspace00000000000001"], directoryId: "cldirectory0000000000001" };

    await expect(getRestrictedSurveyIds([VISIBLE, HIDDEN, "not an id"], scope)).resolves.toEqual([HIDDEN]);
    // CodeRabbit 4928619113: a survey of another organization or directory answers nothing about itself.
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: [VISIBLE, HIDDEN] },
        visibility: "restricted",
        OR: [
          { workspaceId: { in: ["clworkspace00000000000001"] } },
          { workspace: { contactDirectoryId: "cldirectory0000000000001" } },
        ],
      },
      select: { id: true },
    });
    await expect(getRestrictedSurveyIds([], scope)).resolves.toEqual([]);
  });

  test("without a directory, looks in the workspaces alone", async () => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([] as never);

    await getRestrictedSurveyIds([HIDDEN], {
      workspaceIds: ["clworkspace00000000000001"],
      directoryId: null,
    });
    expect(prisma.survey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ OR: [{ workspaceId: { in: ["clworkspace00000000000001"] } }] }),
      })
    );
  });
});
