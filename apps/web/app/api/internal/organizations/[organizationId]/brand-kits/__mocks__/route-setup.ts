import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  isMultipleKitsAllowed: vi.fn(),
  isRemoveBrandingAllowed: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  getOrganizationId: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  getWorkspaces: vi.fn(),
  setOrgDefault: vi.fn(),
  queueAuditEvent: vi.fn<typeof import("@/modules/ee/audit-logs/lib/handler").queueAuditEvent>(),
  signUpload: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getRemoveBrandingPermission: mocks.isRemoveBrandingAllowed,
}));
vi.mock("@/modules/entitlements/lib/feature-access", () => ({ isFeatureOn: mocks.isMultipleKitsAllowed }));
vi.mock("@/modules/brand-kits/lib/kits", () => ({
  listBrandKits: mocks.list,
  createBrandKit: mocks.create,
  getBrandKit: mocks.get,
  getBrandKitOrganizationId: mocks.getOrganizationId,
  updateBrandKit: mocks.update,
  deleteBrandKit: mocks.remove,
  getBrandKitWorkspaces: mocks.getWorkspaces,
  setOrganizationDefaultBrandKit: mocks.setOrgDefault,
}));
vi.mock("@/modules/custom-css/lib/service", async () => {
  const { InvalidInputError, OperationNotAllowedError } = await import("@formbricks/types/errors");
  class CustomCssPlanRequiredError extends OperationNotAllowedError {
    constructor() {
      super("Custom CSS requires Formbricks Pro");
    }
  }
  class CustomCssInvalidError extends InvalidInputError {
    constructor(readonly errors: unknown[]) {
      super("Custom CSS could not be saved");
    }
  }
  return { CustomCssPlanRequiredError, CustomCssInvalidError };
});
vi.mock("@formbricks/database", () => ({ prisma: {} }));
vi.mock("@/modules/storage/service", () => ({ getSignedUrlForUpload: mocks.signUpload }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

export const {
  BrandKitAvailabilityInUseError,
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitReplacementInvalidError,
  BrandKitWorkspaceNotFoundError,
  BrandKitsPlanRequiredError,
} = await import("@/modules/brand-kits/lib/kit-errors");

export const ORG_ID = "clorg11111111111111111111";
export const OTHER_ORG_ID = "clorg22222222222222222222";
export const USER_ID = "cluser1111111111111111111";
export const KIT_ID = "clkit11111111111111111111";
export const WS_1 = "clws111111111111111111111";

export const KIT = {
  id: KIT_ID,
  name: "AEG",
  styling: { allowStyleOverwrite: true },
  logo: null,
  faviconUrl: null,
  availability: "all",
  isOrganizationDefault: false,
  defaultForWorkspaces: [{ id: WS_1, name: "Germany" }],
  surveyCount: 21,
  workflowCount: 0,
  popupCount: 0,
  availableWorkspaceIds: [],
  customCss: null,
  linkPreviewImageUrl: null,
  logoPlacement: "topLeft",
  email: {
    logo: null,
    brand: null,
    brandText: null,
    cardBackground: null,
    cardText: null,
    canvasBackground: null,
    canvasText: null,
    footer: null,
  },
  updatedAt: "2026-12-01T00:00:00.000Z",
};

export const collectionUrl = `http://localhost/api/internal/organizations/${ORG_ID}/brand-kits`;
export const collectionContext = { params: Promise.resolve({ organizationId: ORG_ID }) };
export const kitUrl = `${collectionUrl}/${KIT_ID}`;
export const kitContext = { params: Promise.resolve({ organizationId: ORG_ID, brandKitId: KIT_ID }) };

export const write = (method: string, url: string, body?: unknown) =>
  new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const lastAudit = () => mocks.queueAuditEvent.mock.calls.at(-1)?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.isMultipleKitsAllowed.mockResolvedValue(false);
  mocks.isRemoveBrandingAllowed.mockResolvedValue(true);
  mocks.getOrganizationId.mockResolvedValue(ORG_ID);
  mocks.queueAuditEvent.mockResolvedValue(undefined);
});

export { mocks };
