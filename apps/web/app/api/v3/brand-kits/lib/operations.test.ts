import {
  base,
  brandKitId,
  json,
  kit,
  organizationId,
  session,
  workspaceId,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { can } from "@/lib/authorization";
import { BrandKitsPlanRequiredError } from "@/modules/brand-kits/lib/kit-errors";
import {
  createBrandKit,
  getBrandKit,
  getBrandKitOrganizationId,
  listBrandKitDetails,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";
import { createV3BrandKit, getV3BrandKit, listV3BrandKits, patchV3BrandKit } from "./operations";

const otherOrganizationId = "clorg00000000000000000002";
const apiKey = {
  type: "apiKey",
  apiKeyId: "clkey00000000000000000001",
  organizationId,
  organizationAccess: { accessControl: { read: false, write: true } },
  workspacePermissions: [],
} as unknown as TAuthenticationApiKey;

const auditLog = () => ({}) as TV3AuditLog;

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
