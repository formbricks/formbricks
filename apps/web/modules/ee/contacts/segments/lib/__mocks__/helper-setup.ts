import { prisma } from "@/lib/__mocks__/database";
import { vi } from "vitest";

/** The batched lookup's arguments, as the code under test builds them. */
type TSurveyBatchArgs = { where: { id: { in: string[] }; workspaceId?: string } };
export const mockSurveyFindMany = vi.mocked<(args: TSurveyBatchArgs) => Promise<{ id: string }[]>>(
  prisma.survey.findMany
);
export const mockSurveyFindFirst = vi.mocked<(args: TSurveyBatchArgs) => Promise<{ id: string } | null>>(
  prisma.survey.findFirst
);

// Mock dependencies
vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  getOtherWorkspaceSurveyIds: vi.fn(),
  getRestrictedSurveyIds: vi.fn(),
  getSegment: vi.fn(),
  getSegmentInWorkspace: vi.fn(),
  getSegmentsByIds: vi.fn(),
  getVisibleFilterSurveyIds: vi.fn(),
  hasReachablePrivateSegment: vi.fn(),
  lockSegmentsNestingSegmentInItsScope: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectory: vi.fn(() => Promise.resolve({ id: "cldirectory0000000000001" })),
}));
