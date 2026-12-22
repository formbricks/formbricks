import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { resolveBrandKitMcpReach } from "@/modules/brand-kits/lib/authorization";
import {
  BrandKitAvailabilityInUseError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNotFoundError,
  BrandKitsPlanRequiredError,
} from "@/modules/brand-kits/lib/kit-errors";
import {
  countBrandKitSurveysInWorkspaces,
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  getBrandKitOrganizationId,
  listBrandKitDetails,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import type { TBrandKit } from "@/modules/brand-kits/types";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";
import {
  createV3BrandKit,
  deleteV3BrandKit,
  getV3BrandKit,
  listV3BrandKits,
  patchV3BrandKit,
} from "./operations";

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

const usage = {
  surveys: [{ id: "clsrv00000000000000000001", name: "NPS", workspaceId, workspaceName: "Germany" }],
  surveyCount: 1,
  workflows: [],
  workflowCount: 0,
  popups: [],
  popupCount: 0,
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
    vi.mocked(can).mockImplementation((_actor, action) => Promise.resolve(action === "organization.read"));

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(403);
    expect(can).toHaveBeenCalledWith({ type: "user", id: "cluser0000000000000000001" }, "brandKit.manage", {
      type: "brandKit",
      id: brandKitId,
    });
  });

  test("an API key reads kits with Access Control read", async () => {
    vi.mocked(can).mockImplementation((_actor, action) =>
      Promise.resolve(action === "organization.read_access")
    );

    const read = await getV3BrandKit({ ...base, authentication: apiKey, brandKitId });

    expect(read.status).toBe(200);
  });

  test("an API key without Access Control write can't change a kit", async () => {
    vi.mocked(can).mockImplementation((_actor, action) =>
      Promise.resolve(action === "organization.read_access")
    );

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
    vi.mocked(isFeatureOn).mockResolvedValue(true);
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
    vi.mocked(isFeatureOn).mockResolvedValue(false);
    vi.mocked(createBrandKit).mockRejectedValue(new BrandKitsPlanRequiredError());

    const response = await createV3BrandKit({
      ...base,
      authentication: session,
      body: { organizationId, name: "AEG" },
    });

    expect(response.status).toBe(403);
    expect(await json(response)).toMatchObject({
      code: "brand_kits_plan_required",
      detail:
        "Every plan has one brand kit. More brand kits need Formbricks Pro on Cloud or a Formbricks license when self-hosting.",
    });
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

  test("passes an email style patch to the kit service as sent, null resets included", async () => {
    vi.mocked(updateBrandKit).mockResolvedValue({ kit, customCssWarnings: [], previous: {} as never });

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { email: { brand: null, footer: "<p>Hi</p>" } },
    });

    expect(response.status).toBe(200);
    expect(updateBrandKit).toHaveBeenCalledWith(
      expect.objectContaining({ email: { brand: null, footer: "<p>Hi</p>" } })
    );
    expect((await json(response)).data?.email).toEqual(kit.email);
  });

  test("an email logo filed outside the organization answers 422 brand_kit_image_location naming email", async () => {
    vi.mocked(updateBrandKit).mockRejectedValue(new BrandKitImageLocationError("email"));

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { email: { logo: { type: "custom", url: "/storage/clws111111111111111111111/public/e.png" } } },
    });

    expect(response.status).toBe(422);
    expect((await json(response)).invalid_params).toEqual([
      expect.objectContaining({ name: "email", code: "invalid_reference" }),
    ]);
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

  test("a new image filed outside the kit answers 422 brand_kit_image_location naming the field", async () => {
    vi.mocked(updateBrandKit).mockRejectedValue(new BrandKitImageLocationError("faviconUrl"));

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { faviconUrl: "/storage/clws111111111111111111111/public/fav.png" },
    });

    expect(response.status).toBe(422);
    const body = await json(response);
    expect(body.code).toBe("brand_kit_image_location");
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "faviconUrl", code: "invalid_reference" }),
    ]);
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

describe("errors", () => {
  test("a kit deleted between the access check and the read is 404", async () => {
    vi.mocked(getBrandKit).mockRejectedValue(new BrandKitNotFoundError());

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(404);
  });

  test("a kit gone by the time the read runs is 404", async () => {
    vi.mocked(getBrandKit).mockResolvedValue(null);

    expect((await getV3BrandKit({ ...base, authentication: session, brandKitId })).status).toBe(404);
  });

  test("an unexpected error in a list answers 500, not the kit error mapping", async () => {
    vi.mocked(listBrandKitDetails).mockRejectedValue(new Error("connection lost"));

    const response = await listV3BrandKits({ ...base, authentication: session, organizationId, limit: 10 });

    expect(response.status).toBe(500);
  });

  test("a blank name on create answers 422 brand_kit_name_required", async () => {
    vi.mocked(createBrandKit).mockRejectedValue(new BrandKitNameRequiredError());

    const response = await createV3BrandKit({
      ...base,
      authentication: session,
      body: { organizationId, name: " " },
    });

    expect(response.status).toBe(422);
    const body = await json(response);
    expect(body.code).toBe("brand_kit_name_required");
    expect(body.invalid_params?.[0]).toMatchObject({ name: "name", code: "missing_required_field" });
  });

  test("an organization at the kit limit answers 422 with the count and the limit", async () => {
    vi.mocked(createBrandKit).mockRejectedValue(new BrandKitLimitReachedError(100, 100));

    const response = await createV3BrandKit({
      ...base,
      authentication: session,
      body: { organizationId, name: "AEG" },
    });

    expect(response.status).toBe(422);
    const body = await json(response);
    expect(body.code).toBe("brand_kit_limit_reached");
    expect(body.details).toEqual({ count: 100, limit: 100 });
  });

  test("a created kit gone before it is read back answers 404", async () => {
    vi.mocked(createBrandKit).mockResolvedValue({ id: brandKitId });
    vi.mocked(getBrandKit).mockResolvedValue(null);

    const response = await createV3BrandKit({
      ...base,
      authentication: session,
      body: { organizationId, name: "AEG" },
    });

    expect(response.status).toBe(404);
  });
});

describe("patch audit", () => {
  test("audits the kit before the save and the saved fields, without its usage", async () => {
    const previous = { name: "Old" } as never;
    vi.mocked(updateBrandKit).mockResolvedValue({ kit, customCssWarnings: [], previous });
    const log = {} as Record<string, unknown>;

    const response = await patchV3BrandKit({
      ...base,
      authentication: session,
      brandKitId,
      body: { name: "AEG" },
      auditLog: log as never,
    });

    expect(response.status).toBe(200);
    expect(log.targetId).toBe(brandKitId);
    expect(log.organizationId).toBe(organizationId);
    expect(log.oldObject).toBe(previous);
    expect(log.newObject).toMatchObject({ id: brandKitId, name: "AEG" });
    expect(log.newObject).not.toHaveProperty("surveyCount");
    expect(log.newObject).not.toHaveProperty("defaultForWorkspaces");
  });
});

describe("under an MCP grant limited to selected workspaces", () => {
  const reachedWorkspaceId = "clwsp00000000000000000002";
  const reach = {
    canManage: true,
    workspaceIds: new Set([reachedWorkspaceId]),
    brandKitIds: new Set([brandKitId]),
  };
  const twoWorkspaceKit: TBrandKit = {
    ...kit,
    availableWorkspaceIds: [workspaceId, reachedWorkspaceId],
    defaultForWorkspaces: [
      { id: workspaceId, name: "Germany" },
      { id: reachedWorkspaceId, name: "Norway" },
    ],
  };

  beforeEach(() => {
    vi.mocked(resolveBrandKitMcpReach).mockResolvedValue(reach);
    vi.mocked(countBrandKitSurveysInWorkspaces).mockResolvedValue(new Map([[brandKitId, 1]]));
  });

  test("a kit shows only the reached workspaces and the surveys counted in them", async () => {
    vi.mocked(getBrandKit).mockResolvedValue(twoWorkspaceKit);

    const response = await getV3BrandKit({ ...base, authentication: session, brandKitId });

    expect(response.status).toBe(200);
    expect((await json(response)).data).toMatchObject({
      availability: { type: "workspaces", workspaceIds: [reachedWorkspaceId] },
      defaultForWorkspaces: [{ id: reachedWorkspaceId, name: "Norway" }],
      surveyCount: 1,
    });
    expect(countBrandKitSurveysInWorkspaces).toHaveBeenCalledWith([brandKitId], [reachedWorkspaceId]);
  });

  test("a list leaves out the kits the grant does not reach, and counts none for a kit without surveys", async () => {
    const otherKit: TBrandKit = { ...kit, id: "clkit00000000000000000002", name: "Zanussi" };
    vi.mocked(listBrandKitDetails).mockResolvedValue({
      kits: [{ ...twoWorkspaceKit, availability: "all", availableWorkspaceIds: [] }, otherKit],
      hasMore: false,
    });
    vi.mocked(countBrandKitSurveysInWorkspaces).mockResolvedValue(new Map());

    const response = await listV3BrandKits({ ...base, authentication: session, organizationId, limit: 10 });

    expect(response.status).toBe(200);
    const data = (await response.json()).data as Record<string, unknown>[];
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ id: brandKitId, availability: { type: "all" }, surveyCount: 0 });
  });
});
