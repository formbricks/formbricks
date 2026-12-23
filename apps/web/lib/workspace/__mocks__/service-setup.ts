import { vi } from "vitest";

vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    membership: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));
vi.mock("@/lib/authorization/resource-list", () => ({
  lookupAuthorizedOrganizationIds: vi.fn(),
  lookupAuthorizedWorkspaceIds: vi.fn(),
}));

/**
 * The database row of a workspace fixture: its theme and logo live on its Workspace default kit (ADR-0067),
 * its branding on its organization.
 */
export const asRow = ({
  styling,
  logo,
  linkSurveyBranding,
  inAppSurveyBranding,
  ...workspace
}: {
  styling?: unknown;
  logo?: unknown;
  linkSurveyBranding?: unknown;
  inAppSurveyBranding?: unknown;
  [key: string]: unknown;
}) =>
  ({
    ...workspace,
    defaultBrandKit: { styling, logo },
    organization: { linkSurveyBranding, inAppSurveyBranding },
  }) as never;
