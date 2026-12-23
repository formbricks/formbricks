import {
  base,
  brandKitId,
  json,
  kit,
  organizationId,
  session,
  workspaceId,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { resolveBrandKitMcpReach } from "@/modules/brand-kits/lib/authorization";
import {
  BrandKitAvailabilityInUseError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNotFoundError,
} from "@/modules/brand-kits/lib/kit-errors";
import {
  countBrandKitSurveysInWorkspaces,
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  listBrandKitDetails,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import type { TBrandKit } from "@/modules/brand-kits/types";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import {
  createV3BrandKit,
  deleteV3BrandKit,
  getV3BrandKit,
  listV3BrandKits,
  patchV3BrandKit,
} from "./operations";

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
