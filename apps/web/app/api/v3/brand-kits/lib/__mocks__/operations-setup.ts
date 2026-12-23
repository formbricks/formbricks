import { beforeEach, vi } from "vitest";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { getBrandKit, getBrandKitOrganizationId } from "@/modules/brand-kits/lib/kits";
import type { TBrandKit } from "@/modules/brand-kits/types";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/authorization/context", () => ({
  recordMcpReachConfirmed: vi.fn(),
  recordMcpReachDenied: vi.fn(),
}));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({ resolveBrandKitMcpReach: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/kits", () => ({
  countBrandKitSurveysInWorkspaces: vi.fn(),
  createBrandKit: vi.fn(),
  deleteBrandKit: vi.fn(),
  getBrandKit: vi.fn(),
  getBrandKitOrganizationId: vi.fn(),
  listBrandKitDetails: vi.fn(),
  updateBrandKit: vi.fn(),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getRemoveBrandingPermission: vi.fn(),
}));
vi.mock("@/modules/entitlements/lib/feature-access", () => ({ isFeatureOn: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

export const organizationId = "clorg00000000000000000001";
export const brandKitId = "clkit00000000000000000001";
export const workspaceId = "clwsp00000000000000000001";

export const session = {
  user: { id: "cluser0000000000000000001" },
  expires: "",
} as unknown as TV3Authentication;

export const base = { requestId: "req_1", instance: "/api/v3/brand-kits" };

export const kit: TBrandKit = {
  id: brandKitId,
  name: "AEG",
  styling: { allowStyleOverwrite: false, brandColor: { light: "#cc0000" } },
  logo: { url: "https://cdn.example.com/aeg.png" },
  faviconUrl: null,
  availability: "workspaces",
  isOrganizationDefault: false,
  defaultForWorkspaces: [{ id: workspaceId, name: "Germany" }],
  surveyCount: 3,
  workflowCount: 0,
  popupCount: 0,
  availableWorkspaceIds: [workspaceId],
  customCss: { light: ".a{}", dark: null },
  linkPreviewImageUrl: null,
  logoPlacement: "topCenter",
  email: {
    logo: { type: "none" },
    brand: "#0f766e",
    brandText: null,
    cardBackground: null,
    cardText: null,
    canvasBackground: null,
    canvasText: null,
    footer: "<p><b>AEG</b></p>",
    font: "georgia",
  },
  updatedAt: "2026-12-01T10:00:00.000Z",
};

type TJson = {
  code?: string;
  data?: Record<string, unknown> & { id?: string };
  details?: unknown;
  warnings?: unknown[];
  invalid_params?: { name: string; code?: string }[];
};
export const json = async (response: Response) => (await response.json()) as TJson;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getBrandKitOrganizationId).mockResolvedValue(organizationId);
  vi.mocked(getBrandKit).mockResolvedValue(kit);
  vi.mocked(can).mockResolvedValue(true);
});
