import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TActionClass } from "@formbricks/types/action-classes";
import { AuthorizationError } from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { lockBrandKitForUse } from "@/modules/brand-kits/lib/kit-use";
import {
  createSurveyInput,
  mockActionClass,
  mockOrganizationOutput,
  mockSurveyOutput,
  updateSurveyInput,
} from "./__mock__/survey.mock";
import { createSurvey, updateSurvey } from "./service";

/**
 * A save that changes the survey's kit checks the kit in PostgreSQL before anything is written: the
 * segment writes commit outside the survey's transaction, so a kit refused only inside it would leave a
 * targeting change behind.
 */

vi.mock("@/lib/actionClass/service", () => ({ getActionClasses: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn(),
  subscribeOrganizationMembersToSurveyResponses: vi.fn(),
}));
vi.mock("@/lib/feedback-source/mapping-reconciliation", () => ({
  scheduleFeedbackSourceReconciliation: vi.fn(),
}));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ assertCanUseBrandKit: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/kit-use", () => ({ lockBrandKitForUse: vi.fn() }));

const OTHER_KIT = "clbrandkit00000000000000002";
const actor = { type: "user", id: "user-1" } as const;
const withPrivateSegment = {
  ...mockSurveyOutput,
  segment: { id: "clsegment0000000000000001", isPrivate: true, surveys: [], filters: [] },
} as unknown as typeof mockSurveyOutput;
const kitChange = { ...updateSurveyInput, type: "link", brandKitId: OTHER_KIT } as TSurvey;

beforeEach(() => {
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.survey.update).mockResolvedValue(mockSurveyOutput);
  vi.mocked(prisma.survey.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.survey.findUnique).mockResolvedValue(withPrivateSegment);
  vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(withPrivateSegment);
  vi.mocked(getActionClasses).mockResolvedValue([mockActionClass] as TActionClass[]);
  vi.mocked(assertCanUseBrandKit).mockResolvedValue(undefined);
  vi.mocked(lockBrandKitForUse).mockReset();
});

describe("updateSurvey with a new brand kit", () => {
  test("refuses a kit change without an actor before checking the kit or writing anything", async () => {
    await expect(updateSurvey(kitChange)).rejects.toBeInstanceOf(AuthorizationError);

    expect(assertCanUseBrandKit).not.toHaveBeenCalled();
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("refuses a kit PostgreSQL no longer makes available before touching the survey's targeting", async () => {
    vi.mocked(lockBrandKitForUse).mockRejectedValue(new BrandKitNotUsableError("not_available", OTHER_KIT));

    await expect(updateSurvey(kitChange, { actor })).rejects.toBeInstanceOf(BrandKitNotUsableError);

    expect(prisma.survey.updateMany).not.toHaveBeenCalled();
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });

  test("saves the survey with the new kit when PostgreSQL still makes it available", async () => {
    // The re-read at the end of the transaction returns what the write stored, so the returned kit is
    // the one the save connected, not a fixture value.
    let storedKitId: string | null = withPrivateSegment.brandKitId ?? null;
    vi.mocked(prisma.survey.update).mockImplementation(((args: {
      data: { brandKit?: { connect?: { id: string } } };
    }) => {
      storedKitId = args.data.brandKit?.connect?.id ?? storedKitId;
      return Promise.resolve(mockSurveyOutput);
    }) as never);
    vi.mocked(prisma.survey.findUniqueOrThrow).mockImplementation((() =>
      Promise.resolve({
        ...withPrivateSegment,
        brandKitId: storedKitId,
      })) as never);

    const saved = await updateSurvey(kitChange, { actor });

    expect(saved.brandKitId).toBe(OTHER_KIT);
  });
});

describe("createSurvey with a brand kit", () => {
  const options = {
    creationFacts: { ownerId: null, visibility: "workspace" as const },
    targetingActor: { enforced: true, isOrganizationAdmin: true, kind: "user", userId: "owner" } as const,
  };

  beforeEach(() => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue(mockOrganizationOutput);
    vi.mocked(prisma.survey.create).mockResolvedValue(mockSurveyOutput);
    vi.mocked(prisma.survey.findUniqueOrThrow).mockResolvedValue(mockSurveyOutput);
  });

  test("locks a named kit in the workspace and connects the survey to it", async () => {
    await createSurvey(mockSurveyOutput.workspaceId, createSurveyInput, {
      ...options,
      brandKitId: OTHER_KIT,
    });

    expect(lockBrandKitForUse).toHaveBeenCalledWith(prisma, {
      brandKitId: OTHER_KIT,
      workspaceId: mockSurveyOutput.workspaceId,
    });
    expect(vi.mocked(prisma.survey.create).mock.calls[0][0].data).toMatchObject({
      brandKit: { connect: { id: OTHER_KIT } },
    });
  });

  test("a kit the workspace no longer makes available creates nothing", async () => {
    vi.mocked(lockBrandKitForUse).mockRejectedValue(new BrandKitNotUsableError("not_available", OTHER_KIT));

    await expect(
      createSurvey(mockSurveyOutput.workspaceId, createSurveyInput, { ...options, brandKitId: OTHER_KIT })
    ).rejects.toBeInstanceOf(BrandKitNotUsableError);
    expect(prisma.survey.create).not.toHaveBeenCalled();
  });

  test("without a kit, the database gives the Workspace default kit: nothing is locked or connected", async () => {
    await createSurvey(mockSurveyOutput.workspaceId, createSurveyInput, options);

    expect(lockBrandKitForUse).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.survey.create).mock.calls[0][0].data).not.toHaveProperty("brandKit");
  });
});
