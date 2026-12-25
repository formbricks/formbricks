import { describe, expect, test } from "vitest";
import {
  AuthenticationMethod,
  isClientSideApiRoute,
  isIntegrationRoute,
  isManagementApiRoute,
  isPublicDomainRoute,
  isRouteAllowedForDomain,
} from "./endpoint-validator";

describe("endpoint-validator", () => {
  describe("workflow webhook domain split", () => {
    test("serves the Secret URL receiver only on the public domain", () => {
      const path = "/api/v3/workflows/workflow123/webhook/secret-token";
      expect(isRouteAllowedForDomain(path, true)).toBe(true);
      expect(isRouteAllowedForDomain(path, false)).toBe(false);
    });

    test.each([
      "/api/v3/workflows/workflow123/webhook/regenerate",
      "/api/v3/workflows/workflow123/webhook",
      "/api/v3/workflows",
      "/api/v3/workflows/workflow123/enable",
    ])("keeps management route %s admin-only", (path) => {
      expect(isRouteAllowedForDomain(path, true)).toBe(false);
      expect(isRouteAllowedForDomain(path, false)).toBe(true);
    });

    test.each([
      "/api/v3/workflows//webhook/token",
      "/api/v3/workflows/workflow123/webhook/",
      "/api/v3/workflows/workflow123/webhook/token/extra",
      "/api/v3/workflows/workflow123/webhook/token/",
      "/prefix/api/v3/workflows/workflow123/webhook/token",
    ])("does not classify malformed receiver path %s as public", (path) => {
      expect(isPublicDomainRoute(path)).toBe(false);
    });
  });

  describe("AuthenticationMethod enum", () => {
    test("should have correct values", () => {
      expect(AuthenticationMethod.ApiKey).toBe("apiKey");
      expect(AuthenticationMethod.Session).toBe("session");
      expect(AuthenticationMethod.Both).toBe("both");
      expect(AuthenticationMethod.None).toBe("none");
    });
  });
  describe("isClientSideApiRoute", () => {
    test("should return correct object for client-side API routes with rate limiting", () => {
      expect(isClientSideApiRoute("/api/v1/client/storage")).toEqual({
        isClientSideApi: true,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/v1/client/other")).toEqual({
        isClientSideApi: true,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/v2/client/other")).toEqual({
        isClientSideApi: true,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/v3/client/test")).toEqual({
        isClientSideApi: true,
        isRateLimited: true,
      });
    });

    test("should return correct object for OG route (client-side but not rate limited)", () => {
      expect(isClientSideApiRoute("/api/v1/client/og")).toEqual({
        isClientSideApi: true,
        isRateLimited: false,
      });
      expect(isClientSideApiRoute("/api/v1/client/og/image")).toEqual({
        isClientSideApi: true,
        isRateLimited: false,
      });
    });

    test("should return false for non-client-side API routes", () => {
      expect(isClientSideApiRoute("/api/v1/management/something")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/v1/js/actions")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/something")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/auth/login")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/v1/integrations/webhook")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
    });

    test("should handle edge cases", () => {
      expect(isClientSideApiRoute("/api/v1/client")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/v1/client/")).toEqual({
        isClientSideApi: true,
        isRateLimited: true,
      });
      expect(isClientSideApiRoute("/api/client/test")).toEqual({
        isClientSideApi: false,
        isRateLimited: true,
      });
    });
  });

  describe("isManagementApiRoute", () => {
    test("should return Both for v3 surveys routes", () => {
      expect(isManagementApiRoute("/api/v3/surveys")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.Both,
      });
      expect(isManagementApiRoute("/api/v3/surveys/clxxxxxxxxxxxxxxxxxxxxxxxx")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.Both,
      });
    });

    test("should return correct object for management API routes with API key authentication", () => {
      expect(isManagementApiRoute("/api/v1/management/something")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v2/management/other")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v1/management/surveys")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v3/management/users")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });

    test("should return correct object for storage management routes with both authentication methods", () => {
      expect(isManagementApiRoute("/api/v1/management/storage")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.Both,
      });
      expect(isManagementApiRoute("/api/v1/management/storage/files")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.Both,
      });
      expect(isManagementApiRoute("/api/v1/management/storage/upload")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.Both,
      });
    });

    test("should return correct object for webhooks routes with API key authentication", () => {
      expect(isManagementApiRoute("/api/v1/webhooks")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v1/webhooks/123")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v1/webhooks/webhook-id/config")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });

    test("should return correct object for non-v1 storage management routes (only v1 supports both auth methods)", () => {
      expect(isManagementApiRoute("/api/v2/management/storage")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v3/management/storage/upload")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });

    test("should return correct object for non-v1 webhooks routes (falls back to management regex)", () => {
      expect(isManagementApiRoute("/api/v2/webhooks")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v3/webhooks/123")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v2/management/webhooks")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });

    test("should return correct object for non-management API routes", () => {
      expect(isManagementApiRoute("/api/v1/client/something")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/something")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/auth/login")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v1/integrations/webhook")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });

    test("should handle edge cases", () => {
      expect(isManagementApiRoute("/api/v1/management")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/v1/management/")).toEqual({
        isManagementApi: true,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/management/test")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });

    test("should handle webhooks edge cases", () => {
      expect(isManagementApiRoute("/api/v1/webhook")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/api/webhooks")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
      expect(isManagementApiRoute("/webhooks/api/v1")).toEqual({
        isManagementApi: false,
        authenticationMethod: AuthenticationMethod.ApiKey,
      });
    });
  });

  describe("isIntegrationRoute", () => {
    test("should return true for integration API routes", () => {
      expect(isIntegrationRoute("/api/v1/integrations/webhook")).toBe(true);
      expect(isIntegrationRoute("/api/v2/integrations/slack")).toBe(true);
      expect(isIntegrationRoute("/api/v1/integrations/zapier")).toBe(true);
      expect(isIntegrationRoute("/api/v3/integrations/other")).toBe(true);
    });

    test("should return false for non-integration API routes", () => {
      expect(isIntegrationRoute("/api/v1/client/something")).toBe(false);
      expect(isIntegrationRoute("/api/v1/management/something")).toBe(false);
      expect(isIntegrationRoute("/api/something")).toBe(false);
      expect(isIntegrationRoute("/auth/login")).toBe(false);
      expect(isIntegrationRoute("/integrations/webhook")).toBe(false);
    });

    test("should handle edge cases", () => {
      expect(isIntegrationRoute("/api/v1/integrations")).toBe(false);
      expect(isIntegrationRoute("/api/v1/integrations/")).toBe(true);
      expect(isIntegrationRoute("/api/integrations/test")).toBe(false);
    });
  });
});
