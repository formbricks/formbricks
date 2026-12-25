import { beforeEach, vi } from "vitest";
import type { TV3SurveyTargetingFilters } from "../schemas";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    segment: {
      update: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectoryId: vi.fn(),
  lockWorkspaceDirectory: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/segments/lib/access", () => ({
  assertActorCanTargetWithSegment: vi.fn(),
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn(),
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", () => ({
  getContactAttributeKeys: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  ALL_SEGMENT_SURVEY_REFS: {},
  getSegments: vi.fn(),
  getExistingWorkspaceSurveyIds: vi.fn(),
  isNestedByAnotherSegment: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsContactsEnabled: vi.fn(),
}));

export const EMPTY_FILTERS: TV3SurveyTargetingFilters = [];

beforeEach(() => {
  vi.clearAllMocks();
});
