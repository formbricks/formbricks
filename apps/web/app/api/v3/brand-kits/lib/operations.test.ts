import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import {
  BrandKitAvailabilityInUseError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitsPlanRequiredError,
} from "@/modules/brand-kits/lib/kit-errors";
import {
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  getBrandKitOrganizationId,
  listBrandKitDetails,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import type { TBrandKit } from "@/modules/brand-kits/types";
import {
  getMultipleBrandKitsPermission,
  getRemoveBrandingPermission,
} from "@/modules/ee/license-check/lib/utils";
import {
  createV3BrandKit,
  deleteV3BrandKit,
  getV3BrandKit,
  listV3BrandKits,
  patchV3BrandKit,
} from "./operations";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/modules/brand-kits/lib/kits", () => ({
  createBrandKit: vi.fn(),
  deleteBrandKit: vi.fn(),
  getBrandKit: vi.fn(),
  getBrandKitOrganizationId: vi.fn(),
  listBrandKitDetails: vi.fn(),
  updateBrandKit: vi.fn(),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getMultipleBrandKitsPermission: vi.fn(),
  getRemoveBrandingPermission: vi.fn(),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

const organizationId = "clorg00000000000000000001";
const otherOrganizationId = "clorg00000000000000000002";
const brandKitId = "clkit00000000000000000001";
const workspaceId = "clwsp00000000000000000001";

const session = { user: { id: "cluser0000000000000000001" }, expires: "" } as unknown as TV3Authentication;
const apiKey = {
  type: "apiKey",
  apiKeyId: "clkey00000000000000000001",
  organizationId,
  organizationAccess: { accessControl: { read: false, write: true } },
  workspacePermissions: [],
} as unknown as TAuthenticationApiKey;

const base = { requestId: "req_1", instance: "/api/v3/brand-kits" };

const kit: TBrandKit = {
  id: brandKitId,
  name: "AEG",
  styling: { allowStyleOverwrite: false, brandColor: { light: "#cc0000" } },
  logo: { url: "https://cdn.example.com/aeg.png" },
  faviconUrl: null,
  availability: "workspaces",
  isOrganizationDefault: false,
  defaultForWorkspaces: [{ id: workspaceId, name: "Germany" }],
  surveyCount: 3,
  availableWorkspaceIds: [workspaceId],
  customCss: { light: ".a{}", dark: null },
  linkPreviewImageUrl: null,
  logoPlacement: "topCenter",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const usage = {
  surveys: [{ id: "clsrv00000000000000000001", name: "NPS", workspaceId, workspaceName: "Germany" }],
  surveyCount: 1,
  workspaces: [{ id: workspaceId, name: "Germany" }],
  isOrganizationDefault: false,
};

type TJson = {
  code?: string;
  data?: Record<string, unknown> & { id?: string };
  details?: unknown;
  warnings?: unknown[];
  invalid_params?: { name: string; code?: string }[];
};
const json = async (response: Response) => (await response.json()) as TJson;

const auditLog = () => ({}) as TV3AuditLog;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getBrandKitOrganizationId).mockResolvedValue(organizationId);
  vi.mocked(getBrandKit).mockResolvedValue(kit);
  vi.mocked(can).mockResolvedValue(true);
});

describe("brand kit resource", () => {
  test("a kit reads with its availability as one object, its organization and its lock in styling", async () => {
    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(200);
    expect((await json(response)).data).toEqual({
      id: brandKitId,
      organizationId,
      name: "AEG",
      styling: { allowStyleOverwrite: false, brandColor: { light: "#cc0000" } },
      logo: { url: "https://cdn.example.com/aeg.png" },
      logoPlacement: "topCenter",
      customCss: { light: ".a{}", dark: null },
      faviconUrl: null,
      linkPreviewImageUrl: null,
      availability: { type: "workspaces", workspaceIds: [workspaceId] },
      isOrganizationDefault: false,
      defaultForWorkspaces: [{ id: workspaceId, name: "Germany" }],
      surveyCount: 3,
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
  });

  test("a kit available in all workspaces lists no workspace ids", async () => {
    vi.mocked(getBrandKit).mockResolvedValue({ ...kit, availability: "all", availableWorkspaceIds: [] });

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect((await json(response)).data?.availability).toEqual({ type: "all" });
  });
});

describe("who reaches a kit", () => {
  test("an unknown kit is 404", async () => {
    vi.mocked(getBrandKitOrganizationId).mockResolvedValue(null);

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(404);
  });

  test("a kit of another organization is 404 for an API key, with no authorization check", async () => {
    vi.mocked(getBrandKitOrganizationId).mockResolvedValue(otherOrganizationId);

    const response = await getV3BrandKit({ ...base, authentication: apiKey, brandKitId });

    expect(response.status).toBe(404);
    expect(can).not.toHaveBeenCalled();
  });

  test("a kit of an organization the user is not in is 404", async () => {
    vi.mocked(can).mockResolvedValue(false);

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(404);
  });

  test("a member of the kit's organization who can't manage kits gets 403", async () => {
    vi.mocked(can).mockImplementation(async (_actor, action) => action === "organization.read");

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(403);
    expect(can).toHaveBeenCalledWith({ type: "user", id: "cluser0000000000000000001" }, "brandKit.manage", {
      type: "brandKit",
      id: brandKitId,
    });
  });

  test("an API key reads kits with Access Control read", async () => {
    vi.mocked(can).mockImplementation(async (_actor, action) => action === "organization.read_access");

    const read = await getV3BrandKit({ ...base, authentication: apiKey, brandKitId });

    expect(read.status).toBe(200);
  });

  test("an API key without Access Control write can't change a kit", async () => {
    vi.mocked(can).mockImplementation(async (_actor, action) => action === "organization.read_access");

    const response = await patchV3BrandKit({
      ...base,
      authentication: apiKey,
      brandKitId,
      body: { name: "AEG 2" },
    });

    expect(response.status).toBe(403);
    expect(updateBrandKit).not.toHaveBeenCalled();
  });

  test("listing another organization's kits with an API key is 403", async () => {
    const response = await listV3BrandKits({
      ...base,
      authentication: apiKey,
      organizationId: otherOrganizationId,
      limit: 25,
    });

    expect(response.status).toBe(403);
    expect(listBrandKitDetails).not.toHaveBeenCalled();
  });
});

describe("list and create", () => {
  test("lists one page of the organization's kits, with the cursor of the next", async () => {
    vi.mocked(listBrandKitDetails).mockResolvedValue({ kits: [kit], hasMore: true });

    const response = await listV3BrandKits({ ...base, authentication: session, organizationId, limit: 1 });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { id: string }[];
      meta: { limit: number; nextCursor: string };
    };
    expect(body.data.map((item) => item.id)).toEqual([brandKitId]);
    expect(body.meta.limit).toBe(1);
    expect(listBrandKitDetails).toHaveBeenCalledWith(organizationId, { limit: 1 });

    vi.mocked(listBrandKitDetails).mockResolvedValue({ kits: [], hasMore: false });
    const next = await listV3BrandKits({
      ...base,
      authentication: session,
      organizationId,
      limit: 1,
      cursor: body.meta.nextCursor,
    });
    expect(listBrandKitDetails).toHaveBeenLastCalledWith(organizationId, { limit: 1, afterName: kit.name });
    expect(((await next.json()) as { meta: { nextCursor: null } }).meta.nextCursor).toBeNull();
  });

  test("a cursor the server did not issue is a 400", async () => {
    const response = await listV3BrandKits({
      ...base,
      authentication: session,
      organizationId,
      limit: 1,
      cursor: "not a cursor!",
    });

    expect(response.status).toBe(400);
    expect(listBrandKitDetails).not.toHaveBeenCalled();
  });

  test("lists with the session user's organization manage check", async () => {
    vi.mocked(listBrandKitDetails).mockResolvedValue({ kits: [kit], hasMore: false });

    const response = await listV3BrandKits({ ...base, authentication: session, organizationId, limit: 25 });

    expect(response.status).toBe(200);
    expect(can).toHaveBeenCalledWith(
      { type: "user", id: "cluser0000000000000000001" },
      "organization.manage",
      { type: "organization", id: organizationId }
    );
  });

  test("creates a kit and answers 201 with its location", async () => {
    vi.mocked(getMultipleBrandKitsPermission).mockResolvedValue(true);
    vi.mocked(createBrandKit).mockResolvedValue({ id: brandKitId });
    const log = auditLog();

    const response = await createV3BrandKit({
      ...base,
      authentication: apiKey,
      body: { organizationId, name: "AEG" },
      auditLog: log,
    });

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/brand-kits/${brandKitId}`);
    expect(createBrandKit).toHaveBeenCalledWith({ organizationId, name: "AEG", isMultipleKitsAllowed: true });
    expect(log).toMatchObject({ organizationId, targetId: brandKitId });
  });

  test("a second kit without the plan answers the UI's plan error", async () => {
    vi.mocked(getMultipleBrandKitsPermission).mockResolvedValue(false);
    vi.mocked(createBrandKit).mockRejectedValue(new BrandKitsPlanRequiredError());

    const response = await createV3BrandKit({
      ...base,
      authentication: session,
      body: { organizationId, name: "AEG" },
    });

    expect(response.status).toBe(403);
    expect((await json(response)).code).toBe("brand_kits_plan_required");
  });

  test("a name over its cap answers 422 naming the limit, on create and patch, before anything runs", async () => {
    const name = "x".repeat(101);
    const created = await createV3BrandKit({
      ...base,
      authentication: session,
      body: { organizationId, name },
    });
    const patched = await patchV3BrandKit({ ...base, authentication: session, brandKitId, body: { name } });

    for (const response of [created, patched]) {
      expect(response.status).toBe(422);
      expect((await json(response)).invalid_params).toEqual([
        expect.objectContaining({ name: "name", code: "limit_exceeded" }),
      ]);
    }
    expect(createBrandKit).not.toHaveBeenCalled();
    expect(updateBrandKit).not.toHaveBeenCalled();
  });
});

describe("patch", () => {
  test("saves through the kit service with the gates resolved for the organization", async () => {
    vi.mocked(getRemoveBrandingPermission).mockResolvedValue(true);
    vi.mocked(updateBrandKit).mockResolvedValue({
      kit,
      customCssWarnings: [],
      previous: {} as never,
    });

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { availability: { type: "workspaces", workspaceIds: [workspaceId] } },
    });

    expect(response.status).toBe(200);
    expect(updateBrandKit).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId,
        brandKitId,
        availability: { type: "workspaces", workspaceIds: [workspaceId] },
        isRemoveBrandingAllowed: true,
      })
    );
    const body = await json(response);
    expect(body.data?.id).toBe(brandKitId);
    expect(body.warnings).toEqual([]);
  });

  test("narrowing a kit that removed workspaces still use answers 409 with what uses it", async () => {
    vi.mocked(updateBrandKit).mockRejectedValue(new BrandKitAvailabilityInUseError(usage));

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { availability: { type: "workspaces", workspaceIds: [workspaceId] } },
    });

    expect(response.status).toBe(409);
    const body = await json(response);
    expect(body.code).toBe("brand_kit_availability_in_use");
    expect(body.details).toEqual(usage);
  });

  test("a new favicon without the branding plan answers brand_kit_images_plan_required", async () => {
    vi.mocked(updateBrandKit).mockRejectedValue(new BrandKitImagesPlanRequiredError());

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { faviconUrl: "https://cdn.example.com/fav.png" },
    });

    expect(response.status).toBe(403);
    expect((await json(response)).code).toBe("brand_kit_images_plan_required");
  });
});

describe("delete", () => {
  test("deletes a kit nothing uses, auditing the kit the delete read under its lock", async () => {
    const deleted = { name: "Deleted", styling: { allowStyleOverwrite: true }, logo: null };
    vi.mocked(deleteBrandKit).mockResolvedValue(deleted);
    const auditLog = {} as Record<string, unknown>;
    const response = await deleteV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      auditLog: auditLog as never,
    });

    expect(response.status).toBe(204);
    expect(deleteBrandKit).toHaveBeenCalledWith(organizationId, brandKitId);
    expect(auditLog.oldObject).toEqual(deleted);
  });

  test("a kit in use answers 409 with its usage", async () => {
    vi.mocked(deleteBrandKit).mockRejectedValue(
      new BrandKitInUseError({ ...usage, isOrganizationDefault: true })
    );

    const response = await deleteV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(409);
    const body = await json(response);
    expect(body.code).toBe("brand_kit_in_use");
    expect(body.details).toMatchObject({ isOrganizationDefault: true, surveyCount: 1 });
  });
});
