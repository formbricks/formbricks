import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { requireV3BrandKitAccess, requireV3BrandKitsAccess } from "@/app/api/v3/brand-kits/lib/access";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { DefaultBrandKitOwnerChangedError } from "@/modules/brand-kits/lib/kit-errors";
import { getBrandKitOrganizationId, setOrganizationDefaultBrandKit } from "@/modules/brand-kits/lib/kits";
import { getV3Organization, patchV3Organization } from "./organization-resource";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { organization: { findUnique: vi.fn() } } }));
vi.mock("@/app/api/v3/brand-kits/lib/access", () => ({
  requireV3BrandKitAccess: vi.fn(),
  requireV3BrandKitsAccess: vi.fn(),
}));
vi.mock("@/modules/brand-kits/lib/kits", () => ({
  getBrandKitOrganizationId: vi.fn(),
  setOrganizationDefaultBrandKit: vi.fn(),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })) },
}));

const organizationId = "clorg00000000000000000001";
const brandKitId = "clkit00000000000000000002";
const authentication = {} as TV3Authentication;
const base = { authentication, organizationId, requestId: "req_1", instance: "/api/v3/organizations/x" };
const UPDATED_AT = new Date("2026-12-01T10:00:00.000Z");
const access = { organizationId, actor: { type: "user", id: "u" }, principal: "u" } as const;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireV3BrandKitsAccess).mockResolvedValue(access);
  vi.mocked(requireV3BrandKitAccess).mockResolvedValue(access);
  vi.mocked(getBrandKitOrganizationId).mockResolvedValue(organizationId);
  vi.mocked(prisma.organization.findUnique).mockResolvedValue({
    id: organizationId,
    name: "Electrolux",
    defaultBrandKitId: brandKitId,
    updatedAt: UPDATED_AT,
  } as never);
});

describe("organization resource", () => {
  test("reads the organization with its Organization default kit, with kit read access", async () => {
    const response = await getV3Organization(base);

    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: unknown }).data).toEqual({
      id: organizationId,
      name: "Electrolux",
      defaultBrandKitId: brandKitId,
      updatedAt: UPDATED_AT.toISOString(),
    });
    expect(requireV3BrandKitsAccess).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId, level: "read" })
    );
  });

  test("only those who manage kits set the Organization default kit", async () => {
    vi.mocked(requireV3BrandKitsAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await patchV3Organization({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(403);
    expect(requireV3BrandKitsAccess).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId, level: "write" })
    );
    expect(setOrganizationDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("a kit of another organization answers 422 naming defaultBrandKitId", async () => {
    vi.mocked(getBrandKitOrganizationId).mockResolvedValue("clorg00000000000000000009");

    const response = await patchV3Organization({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(422);
    const body = (await response.json()) as { invalid_params: { name: string; code: string }[] };
    expect(body.invalid_params[0]).toMatchObject({ name: "defaultBrandKitId", code: "invalid_reference" });
    expect(setOrganizationDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("sets the Organization default kit and audits the previous one", async () => {
    vi.mocked(setOrganizationDefaultBrandKit).mockResolvedValue({ previousBrandKitId: null });
    const auditLog = {} as TV3AuditLog;

    const response = await patchV3Organization({
      ...base,
      body: { defaultBrandKitId: brandKitId },
      auditLog,
    });

    expect(response.status).toBe(200);
    // No precondition: the write applies to the organization as stored.
    expect(setOrganizationDefaultBrandKit).toHaveBeenCalledWith(organizationId, brandKitId, undefined);
    expect(auditLog).toMatchObject({
      organizationId,
      targetId: organizationId,
      oldObject: { defaultBrandKitId: null },
      newObject: { defaultBrandKitId: brandKitId },
    });
  });

  test("passes the caller's expectedUpdatedAt to the write, which holds it", async () => {
    vi.mocked(setOrganizationDefaultBrandKit).mockResolvedValue({ previousBrandKitId: null });

    const response = await patchV3Organization({
      ...base,
      body: { defaultBrandKitId: brandKitId, expectedUpdatedAt: UPDATED_AT.toISOString() },
    });

    expect(response.status).toBe(200);
    expect(setOrganizationDefaultBrandKit).toHaveBeenCalledWith(organizationId, brandKitId, UPDATED_AT);
  });

  test("an organization changed since the caller's read answers 409 with both timestamps", async () => {
    const later = new Date("2026-12-01T11:00:00.000Z");
    vi.mocked(setOrganizationDefaultBrandKit).mockRejectedValue(
      new DefaultBrandKitOwnerChangedError("organization", UPDATED_AT, later)
    );

    const response = await patchV3Organization({
      ...base,
      body: { defaultBrandKitId: brandKitId, expectedUpdatedAt: UPDATED_AT.toISOString() },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "conflict",
      details: { expectedUpdatedAt: UPDATED_AT.toISOString(), currentUpdatedAt: later.toISOString() },
    });
  });
});

describe("unexpected errors", () => {
  test("a failed read answers 500", async () => {
    vi.mocked(prisma.organization.findUnique).mockRejectedValue(new Error("connection lost"));

    expect((await getV3Organization(base)).status).toBe(500);
  });

  test("a failed write that is not a precondition problem answers 500", async () => {
    vi.mocked(setOrganizationDefaultBrandKit).mockRejectedValue(new Error("connection lost"));

    const response = await patchV3Organization({ ...base, body: { defaultBrandKitId: brandKitId } });

    expect(response.status).toBe(500);
  });
});
