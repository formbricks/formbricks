import { NextRequest } from "next/server";
import { describe, expect, test, vi } from "vitest";
import { err, ok } from "@formbricks/types/error-handlers";
import { authenticatedApiClient } from "@/modules/api/v2/auth/authenticated-api-client";
import { getRoles } from "./lib/utils";
import { GET } from "./route";

vi.mock("@/modules/api/v2/auth/authenticated-api-client", () => ({
  authenticatedApiClient: vi.fn(({ handler }: { handler: () => Promise<Response> }) => handler()),
}));
vi.mock("@/modules/api/v2/lib/utils-edge", () => ({ logApiErrorEdge: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: vi.fn() }));
vi.mock("./lib/utils", () => ({ getRoles: vi.fn() }));

describe("GET /api/v2/roles", () => {
  const request = new NextRequest("https://example.com/api/v2/roles");

  test("returns the available roles for an organization-only API key", async () => {
    vi.mocked(getRoles).mockReturnValueOnce(ok({ data: ["owner", "member"] }));

    const response = await GET(request);

    expect(authenticatedApiClient).toHaveBeenCalledWith(
      expect.objectContaining({ request, allowOrganizationOnlyApiKey: true })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: ["owner", "member"] });
  });

  test("returns a generic 500 without exposing the role lookup failure", async () => {
    vi.mocked(getRoles).mockReturnValueOnce(
      err({ type: "internal_server_error", details: [{ field: "roles", issue: "Failed to get roles" }] })
    );

    const response = await GET(request);

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: 500, message: "Internal Server Error" } });
    expect(JSON.stringify(body)).not.toContain("Failed to get roles");
  });
});
