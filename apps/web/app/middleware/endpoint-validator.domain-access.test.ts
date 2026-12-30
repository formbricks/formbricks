import { describe, expect, test } from "vitest";
import {
  AuthenticationMethod,
  isAuthProtectedRoute,
  isClientSideApiRoute,
  isIntegrationRoute,
  isManagementApiRoute,
  isPublicDomainRoute,
  isRouteAllowedForDomain,
} from "./endpoint-validator";

describe("endpoint-validator", () => {
  describe("isRouteAllowedForDomain", () => {
    describe("public domain routing", () => {
      test("should allow public routes on public domain", () => {
        expect(isRouteAllowedForDomain("/s/survey123", true)).toBe(true);
        expect(isRouteAllowedForDomain("/c/jwt-token", true)).toBe(true);
        expect(isRouteAllowedForDomain("/p/pretty123", true)).toBe(true);
        expect(isRouteAllowedForDomain("/api/v1/client/test", true)).toBe(true);
        expect(isRouteAllowedForDomain("/api/v2/client/other", true)).toBe(true);
        expect(isRouteAllowedForDomain("/health", true)).toBe(true);
        expect(isRouteAllowedForDomain("/storage/env123/public/file.jpg", true)).toBe(true);
        // Static assets not tested - middleware doesn't run on them
      });

      test("should block admin routes on public domain", () => {
        expect(isRouteAllowedForDomain("/", true)).toBe(false);
        expect(isRouteAllowedForDomain("/environments/123", true)).toBe(false);
        expect(isRouteAllowedForDomain("/auth/login", true)).toBe(false);
        expect(isRouteAllowedForDomain("/api/v1/management/users", true)).toBe(false);
        expect(isRouteAllowedForDomain("/api/v1/integrations/webhook", true)).toBe(false);
        expect(isRouteAllowedForDomain("/organizations/123", true)).toBe(false);
        expect(isRouteAllowedForDomain("/setup/organization", true)).toBe(false);
      });
    });

    describe("the link-survey gate routes under /api/internal", () => {
      const gateRoutes = [
        "/api/internal/link-survey-verification-emails",
        "/api/internal/link-survey-pin-verifications",
        "/api/internal/link-survey-continuations",
        "/api/internal/link-survey-continuation-checks",
        "/api/internal/link-survey-restarts",
        "/api/internal/survey-invite-opens",
        "/api/internal/survey-invite-restarts",
      ];

      test("are served on the public domain, where the link-survey page calls them", () => {
        for (const route of gateRoutes) {
          expect(isRouteAllowedForDomain(route, true)).toBe(true);
        }
      });

      test("are the only /api/internal paths the public domain serves", () => {
        for (const route of [
          "/api/internal",
          "/api/internal/",
          "/api/internal/signups",
          "/api/internal/setup-token-verifications",
          "/api/internal/verification-emails",
          "/api/internal/invites/acceptances",
          "/api/internal/surveys/survey123/copies",
          "/api/internal/link-survey-verification-emails/extra",
          "/api/internal/link-survey-pin-verifications/extra",
          "/api/internal/link-survey-pin-verifications-other",
          "/api/internal/x/api/internal/link-survey-pin-verifications",
          "/api/internal/survey-invite-opens/extra",
        ]) {
          expect(isRouteAllowedForDomain(route, true)).toBe(false);
        }
      });

      test("stay off the admin domain, like the rest of the public-only routes", () => {
        for (const route of gateRoutes) {
          expect(isRouteAllowedForDomain(route, false)).toBe(false);
        }
      });
    });

    describe("admin domain routing", () => {
      test("should allow admin routes on admin domain", () => {
        expect(isRouteAllowedForDomain("/", false)).toBe(true);
        expect(isRouteAllowedForDomain("/environments/123", false)).toBe(true);
        expect(isRouteAllowedForDomain("/auth/login", false)).toBe(true);
        expect(isRouteAllowedForDomain("/api/v1/management/users", false)).toBe(true);
        expect(isRouteAllowedForDomain("/api/v1/integrations/webhook", false)).toBe(true);
        expect(isRouteAllowedForDomain("/health", false)).toBe(true);
        expect(isRouteAllowedForDomain("/storage/env123/public/file.jpg", false)).toBe(true);
        expect(isRouteAllowedForDomain("/pipeline/jobs", false)).toBe(true);
        expect(isRouteAllowedForDomain("/unknown/route", false)).toBe(true);
      });

      test("should block public-only routes on admin domain when PUBLIC_URL is configured", () => {
        expect(isRouteAllowedForDomain("/s/survey123", false)).toBe(false);
        expect(isRouteAllowedForDomain("/s/survey-id-with-dashes", false)).toBe(false);
        expect(isRouteAllowedForDomain("/c/jwt-token", false)).toBe(false);
        expect(isRouteAllowedForDomain("/i/aB3dE5gH7jK9mN1pQ3sT5v", false)).toBe(false);
        expect(isRouteAllowedForDomain("/preview/aB3dE5gH7jK9mN1pQ3sT5v", false)).toBe(false);
        expect(isRouteAllowedForDomain("/c/very-long-jwt-token-123", false)).toBe(false);
        expect(isRouteAllowedForDomain("/p/pretty123", false)).toBe(false);
        expect(isRouteAllowedForDomain("/p/pretty-name-with-dashes", false)).toBe(false);
        expect(isRouteAllowedForDomain("/api/v1/client/test", false)).toBe(false);
        expect(isRouteAllowedForDomain("/api/v2/client/other", false)).toBe(false);
      });
    });

    describe("edge cases", () => {
      test("should handle empty paths", () => {
        expect(isRouteAllowedForDomain("", true)).toBe(false);
        expect(isRouteAllowedForDomain("", false)).toBe(true);
      });

      test("should handle paths with query parameters and fragments", () => {
        expect(isRouteAllowedForDomain("/s/survey123?param=value", true)).toBe(true);
        expect(isRouteAllowedForDomain("/s/survey123#section", true)).toBe(true);
        expect(isRouteAllowedForDomain("/p/pretty123?param=value", true)).toBe(true);
        expect(isRouteAllowedForDomain("/p/pretty123#section", true)).toBe(true);
        expect(isRouteAllowedForDomain("/environments/123?tab=settings", true)).toBe(false);
        expect(isRouteAllowedForDomain("/environments/123?tab=settings", false)).toBe(true);
      });
    });
  });

  describe("comprehensive integration tests", () => {
    describe("URL parsing edge cases", () => {
      test("should handle paths with query parameters", () => {
        expect(isPublicDomainRoute("/s/survey123?param=value&other=test")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty123?param=value&other=test")).toBe(true);
        expect(isPublicDomainRoute("/api/v1/client/test?query=data")).toBe(true);
        expect(isPublicDomainRoute("/environments/123?tab=settings")).toBe(false);
        expect(isAuthProtectedRoute("/environments/123?tab=overview")).toBe(true);
      });

      test("should handle paths with fragments", () => {
        expect(isPublicDomainRoute("/s/survey123#section")).toBe(true);
        expect(isPublicDomainRoute("/c/jwt-token#top")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty123#section")).toBe(true);
        expect(isPublicDomainRoute("/environments/123#overview")).toBe(false);
        expect(isAuthProtectedRoute("/organizations/456#settings")).toBe(true);
      });

      test("should handle trailing slashes", () => {
        expect(isPublicDomainRoute("/s/survey123/")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty123/")).toBe(true);
        expect(isPublicDomainRoute("/api/v1/client/test/")).toBe(true);
        expect(isManagementApiRoute("/api/v1/management/test/")).toEqual({
          isManagementApi: true,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });
        expect(isIntegrationRoute("/api/v1/integrations/webhook/")).toBe(true);
      });
    });

    describe("nested route handling", () => {
      test("should handle nested survey routes", () => {
        expect(isPublicDomainRoute("/s/survey123/preview")).toBe(true);
        expect(isPublicDomainRoute("/s/survey123/embed")).toBe(true);
        expect(isPublicDomainRoute("/s/survey123/thank-you")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty123/preview")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty123/embed")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty123/thank-you")).toBe(true);
      });

      test("should handle nested client API routes", () => {
        expect(isPublicDomainRoute("/api/v1/client/env123/actions")).toBe(true);
        expect(isPublicDomainRoute("/api/v2/client/env456/responses")).toBe(true);
        expect(isPublicDomainRoute("/api/v1/client/env789/surveys/123")).toBe(true);
        expect(isClientSideApiRoute("/api/v1/client/env123/actions")).toEqual({
          isClientSideApi: true,
          isRateLimited: true,
        });
      });

      test("should handle deeply nested admin routes", () => {
        expect(isAuthProtectedRoute("/environments/123/surveys/456/settings")).toBe(true);
        expect(isAuthProtectedRoute("/organizations/789/members/123/roles")).toBe(true);
        expect(isAuthProtectedRoute("/setup/organization/team/invites")).toBe(true);
      });
    });

    describe("version handling", () => {
      test("should handle different API versions correctly", () => {
        // Client API - only v1 and v2 supported in public routes
        expect(isPublicDomainRoute("/api/v1/client/test")).toBe(true);
        expect(isPublicDomainRoute("/api/v2/client/test")).toBe(true);
        expect(isPublicDomainRoute("/api/v3/client/test")).toBe(false);

        // Management API - all versions supported
        expect(isManagementApiRoute("/api/v1/management/test")).toEqual({
          isManagementApi: true,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });
        expect(isManagementApiRoute("/api/v2/management/test")).toEqual({
          isManagementApi: true,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });
        expect(isManagementApiRoute("/api/v3/management/test")).toEqual({
          isManagementApi: true,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });

        // Integration API - all versions supported
        expect(isIntegrationRoute("/api/v1/integrations/test")).toBe(true);
        expect(isIntegrationRoute("/api/v2/integrations/test")).toBe(true);
        expect(isIntegrationRoute("/api/v3/integrations/test")).toBe(true);
      });
    });

    describe("special characters in routes", () => {
      test("should handle special characters in survey IDs", () => {
        expect(isPublicDomainRoute("/s/survey-123_test.v2")).toBe(true);
        expect(isPublicDomainRoute("/c/jwt.token.with.dots")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty-123_test.v2")).toBe(true);
      });
    });

    describe("security considerations", () => {
      test("should properly validate malicious or injection-like URLs", () => {
        // SQL injection-like attempts
        expect(isPublicDomainRoute("/s/'; DROP TABLE users; --")).toBe(true); // Still valid survey ID format
        expect(isPublicDomainRoute("/p/'; DROP TABLE users; --")).toBe(true);
        expect(isManagementApiRoute("/api/v1/management/'; DROP TABLE users; --")).toEqual({
          isManagementApi: true,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });

        // Path traversal attempts
        expect(isPublicDomainRoute("/s/../../../etc/passwd")).toBe(true); // Still matches pattern
        expect(isPublicDomainRoute("/p/../../../etc/passwd")).toBe(true);
        expect(isAuthProtectedRoute("/environments/../../../etc/passwd")).toBe(true);

        // XSS-like attempts
        expect(isPublicDomainRoute("/s/<script>alert('xss')</script>")).toBe(true);
        expect(isPublicDomainRoute("/p/<script>alert('xss')</script>")).toBe(true);
        expect(isClientSideApiRoute("/api/v1/client/<script>alert('xss')</script>")).toEqual({
          isClientSideApi: true,
          isRateLimited: true,
        });
      });

      test("should handle URL encoding", () => {
        expect(isPublicDomainRoute("/s/survey%20123")).toBe(true);
        expect(isPublicDomainRoute("/c/jwt%2Etoken")).toBe(true);
        expect(isPublicDomainRoute("/p/pretty%20123")).toBe(true);
        // %2F is not a separator: this is one segment, not /environments/123
        expect(isAuthProtectedRoute("/environments%2F123")).toBe(false);
        expect(isManagementApiRoute("/api/v1/management/test%20route")).toEqual({
          isManagementApi: true,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });
      });
    });

    describe("performance considerations", () => {
      test("should handle very long URLs efficiently", () => {
        const longSurveyId = "a".repeat(1000);
        const longPath = `s/${longSurveyId}`;
        expect(isPublicDomainRoute(`/${longPath}`)).toBe(true);
      });

      test("should handle empty and minimal inputs", () => {
        expect(isPublicDomainRoute("")).toBe(false);
        expect(isClientSideApiRoute("")).toEqual({
          isClientSideApi: false,
          isRateLimited: true,
        });
        expect(isManagementApiRoute("")).toEqual({
          isManagementApi: false,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });
        expect(isIntegrationRoute("")).toBe(false);
        expect(isAuthProtectedRoute("")).toBe(false);
      });
    });

    describe("case sensitivity", () => {
      test("should be case sensitive for route patterns, except the auth check", () => {
        // These should not match due to case sensitivity
        expect(isPublicDomainRoute("/S/survey123")).toBe(false);
        expect(isPublicDomainRoute("/C/jwt-token")).toBe(false);
        expect(isPublicDomainRoute("/P/pretty123")).toBe(false);
        expect(isClientSideApiRoute("/API/V1/CLIENT/test")).toEqual({
          isClientSideApi: false,
          isRateLimited: true,
        });
        expect(isManagementApiRoute("/API/V1/MANAGEMENT/test")).toEqual({
          isManagementApi: false,
          authenticationMethod: AuthenticationMethod.ApiKey,
        });
        expect(isIntegrationRoute("/API/V1/INTEGRATIONS/test")).toBe(false);
        // Next matches routes case-insensitively, so the protection check must too
        expect(isAuthProtectedRoute("/ENVIRONMENTS/123")).toBe(true);
      });
    });
  });
});
