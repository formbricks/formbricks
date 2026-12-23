import {
  OWN_PRIVATE_SEGMENT,
  draftSurveyWithOwnPrivateSegment,
  mockDirectoryId,
} from "./__mocks__/service-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TActionClass } from "@formbricks/types/action-classes";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TBaseFilters } from "@formbricks/types/segment";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import {
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { updateSurvey, updateSurveyInternal } from "./service";

// Decision 3: a new workspace has no contact directory until an owner or manager assigns one. Its app
// surveys still get a private segment, kept in the workspace, and it takes no filters.
describe("app survey targeting in a workspace with no contact directory", () => {
  const PLAN_FILTER = [
    {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TBaseFilters;

  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  afterEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(mockDirectoryId);
  });

  const saveDraft = (filters: TBaseFilters) =>
    updateSurveyInternal(
      {
        ...updateSurveyInput,
        status: "draft",
        type: "app",
        segment: { ...OWN_PRIVATE_SEGMENT, filters },
      } as never,
      true
    );

  test("saves the survey's own private segment again", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: null,
      workspaceId: updateSurveyInput.workspaceId,
    });
    mockedPrisma(prisma).survey.update.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });

    await saveDraft([]);

    expect(prisma.segment.updateMany).toHaveBeenCalledTimes(1);
  });

  test("refuses filters, which could match no contact", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(draftSurveyWithOwnPrivateSegment());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: null,
      workspaceId: updateSurveyInput.workspaceId,
    });

    await expect(saveDraft(PLAN_FILTER)).rejects.toThrow(
      new InvalidInputError(CONTACT_DIRECTORY_MISSING_MESSAGE)
    );
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });

  test("still refuses another workspace's segment", async () => {
    // Stored with no segment, so the one sent is not the survey's own (that one is kept, see below).
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce({ ...mockSurveyOutput, status: "draft" });
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: null,
      workspaceId: "clotherworkspace1234567890",
    });

    await expect(saveDraft([])).rejects.toThrow(ResourceNotFoundError);
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });
});

describe("an app survey stored on another contact directory's segment (decisions 1 and 4)", () => {
  const OLD_DIRECTORY_FILTER = [
    {
      id: "clf01234567890123456789012",
      connector: null,
      resource: {
        id: "clf11234567890123456789012",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TBaseFilters;

  /** The live survey as stored: on its own private segment, which sits in the directory it left. */
  const storedSurvey = () => ({
    ...mockSurveyOutput,
    status: "inProgress" as const,
    type: "app" as const,
    segment: {
      ...OWN_PRIVATE_SEGMENT,
      filters: OLD_DIRECTORY_FILTER,
      surveys: [{ id: updateSurveyInput.id }],
    },
  });

  const pause = (filters: TBaseFilters = OLD_DIRECTORY_FILTER, segmentId = OWN_PRIVATE_SEGMENT.id) =>
    updateSurvey({
      ...updateSurveyInput,
      name: "Renamed",
      status: "paused",
      type: "app",
      segment: { ...OWN_PRIVATE_SEGMENT, id: segmentId, filters },
    });

  const expectNoSegmentWrite = () => {
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
    expect(prisma.segment.update).not.toHaveBeenCalled();
    expect(prisma.segment.deleteMany).not.toHaveBeenCalled();
    expect(prisma.survey.updateMany).not.toHaveBeenCalled();
    // The one survey write is the save itself, which carries no segment.
    expect(prisma.survey.update).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).not.toHaveProperty("segment");
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getActionClasses).mockResolvedValueOnce([mockActionClass] as TActionClass[]);
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(mockOrganizationOutput);
  });

  afterEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(mockDirectoryId);
  });

  test("saves a status change and an edit after the workspace joined another directory", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });
    prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

    await pause();

    expect(vi.mocked(prisma.survey.update).mock.calls[0][0].data).toMatchObject({
      name: "Renamed",
      status: "paused",
    });
    expectNoSegmentWrite();
  });

  test("saves when the workspace has no directory, filters and all", async () => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null);
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });
    prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

    await pause();

    expectNoSegmentWrite();
  });

  test("writes no filter edit to that segment", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });
    prisma.survey.update.mockResolvedValueOnce(mockSurveyOutput);

    await pause([]);

    expectNoSegmentWrite();
  });

  test("still refuses another directory's segment the survey is not stored with", async () => {
    mockedPrisma(prisma).survey.findUnique.mockResolvedValueOnce(storedSurvey());
    mockedPrisma(prisma).segment.findUnique.mockResolvedValueOnce({
      directoryId: "cloldirectory00000000001",
      workspaceId: updateSurveyInput.workspaceId,
    });

    await expect(pause(OLD_DIRECTORY_FILTER, "clforeignsegment00000001")).rejects.toThrow(
      ResourceNotFoundError
    );
    expect(prisma.survey.update).not.toHaveBeenCalled();
    expect(prisma.segment.updateMany).not.toHaveBeenCalled();
  });
});
