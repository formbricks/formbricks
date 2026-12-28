import { describe, expect, test } from "vitest";
import { isAdminDomainRoute, isAuthProtectedRoute, isPublicDomainRoute } from "./endpoint-validator";

describe("endpoint-validator", () => {
  describe("isAuthProtectedRoute", () => {
    test("should return true for protected routes", () => {
      expect(isAuthProtectedRoute("/environments")).toBe(true);
      expect(isAuthProtectedRoute("/environments/something")).toBe(true);
      expect(isAuthProtectedRoute("/environments/123/surveys")).toBe(true);
      expect(isAuthProtectedRoute("/setup/organization")).toBe(true);
      expect(isAuthProtectedRoute("/setup/organization/create")).toBe(true);
      expect(isAuthProtectedRoute("/organizations")).toBe(true);
      expect(isAuthProtectedRoute("/organizations/something")).toBe(true);
      expect(isAuthProtectedRoute("/organizations/123/settings")).toBe(true);
    });

    test("protects the authenticated app surface (app/(app) route tree) and its deep links", () => {
      expect(isAuthProtectedRoute("/workspaces")).toBe(true);
      expect(isAuthProtectedRoute("/workspaces/abc123/surveys/xyz/summary")).toBe(true);
      expect(isAuthProtectedRoute("/workspaces/abc123/settings/workspace/general")).toBe(true);
      expect(isAuthProtectedRoute("/account/settings/profile")).toBe(true);
      expect(isAuthProtectedRoute("/account/authorize")).toBe(true);
      expect(isAuthProtectedRoute("/attachment-exports/abc123")).toBe(true);
      expect(isAuthProtectedRoute("/organizations/abc/workspaces/new/survey")).toBe(true);
    });

    test("matches on a path-segment boundary, ignoring case and a trailing slash", () => {
      expect(isAuthProtectedRoute("/workspaces/")).toBe(true);
      expect(isAuthProtectedRoute("/Workspaces/abc")).toBe(true);
      expect(isAuthProtectedRoute("/ACCOUNT/settings")).toBe(true);
      expect(isAuthProtectedRoute("/workspace")).toBe(false);
      expect(isAuthProtectedRoute("/workspaces-foo")).toBe(false);
      expect(isAuthProtectedRoute("/accounting")).toBe(false);
      expect(isAuthProtectedRoute("/account-deleted")).toBe(false);
      expect(isAuthProtectedRoute("/organizations-x")).toBe(false);
      expect(isAuthProtectedRoute("/environmentsfoo")).toBe(false);
      expect(isAuthProtectedRoute("/setup/organization-x")).toBe(false);
      expect(isAuthProtectedRoute("/setup/organizationX/create")).toBe(false);
    });

    test("leaves public routes under similar prefixes alone", () => {
      expect(isAuthProtectedRoute("/s/workspaces")).toBe(false);
      expect(isAuthProtectedRoute("/c/account")).toBe(false);
      expect(isAuthProtectedRoute("/auth/account-deleted")).toBe(false);
      expect(isAuthProtectedRoute("/auth/verify-email")).toBe(false);
      expect(isAuthProtectedRoute("/invite")).toBe(false);
      expect(isAuthProtectedRoute("/share/abc")).toBe(false);
      expect(isAuthProtectedRoute("/api/v1/management/workspaces")).toBe(false);
      expect(isAuthProtectedRoute("/api/v3/workspaces/abc")).toBe(false);
      expect(isAuthProtectedRoute("/setup")).toBe(false);
    });

    test("protects the ID-free marketing links so logged-out visitors log in first", () => {
      expect(isAuthProtectedRoute("/billing")).toBe(true);
      expect(isAuthProtectedRoute("/settings/teams")).toBe(true);
      expect(isAuthProtectedRoute("/contacts/segments")).toBe(true);
      expect(isAuthProtectedRoute("/billing-confirmation")).toBe(false);
    });

    test("should return false for non-protected routes", () => {
      expect(isAuthProtectedRoute("/auth/login")).toBe(false);
      expect(isAuthProtectedRoute("/auth/signup")).toBe(false);
      expect(isAuthProtectedRoute("/api/something")).toBe(false);
      expect(isAuthProtectedRoute("/api/v1/client/test")).toBe(false);
      expect(isAuthProtectedRoute("/")).toBe(false);
      expect(isAuthProtectedRoute("/s/survey123")).toBe(false);
      expect(isAuthProtectedRoute("/p/pretty-url")).toBe(false);
      expect(isAuthProtectedRoute("/c/jwt-token")).toBe(false);
      expect(isAuthProtectedRoute("/health")).toBe(false);
    });

    test("should handle edge cases", () => {
      expect(isAuthProtectedRoute("/environment")).toBe(false); // partial match should not work
      expect(isAuthProtectedRoute("/organization")).toBe(false); // partial match should not work
      expect(isAuthProtectedRoute("/setup/team")).toBe(false); // not in protected routes
      expect(isAuthProtectedRoute("/setup")).toBe(false); // partial match should not work
    });
  });

  describe("isPublicDomainRoute", () => {
    test("should return true for health endpoint", () => {
      expect(isPublicDomainRoute("/health")).toBe(true);
    });

    test("should return true for public storage routes", () => {
      expect(isPublicDomainRoute("/storage/env123/public/file.jpg")).toBe(true);
      expect(isPublicDomainRoute("/storage/abc-456/public/document.pdf")).toBe(true);
      expect(isPublicDomainRoute("/storage/env123/public/folder/image.png")).toBe(true);
    });

    test("should return false for private storage routes", () => {
      expect(isPublicDomainRoute("/storage/env123/private/file.jpg")).toBe(false);
      expect(isPublicDomainRoute("/storage/env123")).toBe(false);
      expect(isPublicDomainRoute("/storage")).toBe(false);
    });

    // Static assets are not handled by domain routing - middleware doesn't run on them

    test("should return true for survey routes", () => {
      expect(isPublicDomainRoute("/s/survey123")).toBe(true);
      expect(isPublicDomainRoute("/s/survey-id-with-dashes")).toBe(true);
      expect(isPublicDomainRoute("/s/survey_id_with_underscores")).toBe(true);
      expect(isPublicDomainRoute("/s/abc123def456")).toBe(true);
    });

    test("should return false for malformed survey routes", () => {
      expect(isPublicDomainRoute("/s/")).toBe(false);
      expect(isPublicDomainRoute("/s")).toBe(false);
      expect(isPublicDomainRoute("/survey/123")).toBe(false);
    });

    test("should return true for contact survey routes", () => {
      expect(isPublicDomainRoute("/c/jwt-token")).toBe(true);
      expect(isPublicDomainRoute("/c/very-long-jwt-token-123")).toBe(true);
      expect(isPublicDomainRoute("/c/token.with.dots")).toBe(true);
      expect(isPublicDomainRoute("/i/aB3dE5gH7jK9mN1pQ3sT5v")).toBe(true);
      expect(isPublicDomainRoute("/preview/aB3dE5gH7jK9mN1pQ3sT5v")).toBe(true);
      expect(isPublicDomainRoute("/preview")).toBe(false);
    });

    test("should return false for malformed contact survey routes", () => {
      expect(isPublicDomainRoute("/c/")).toBe(false);
      expect(isPublicDomainRoute("/c")).toBe(false);
      expect(isPublicDomainRoute("/contact/token")).toBe(false);
    });

    test("should return true for pretty URL survey routes", () => {
      expect(isPublicDomainRoute("/p/pretty123")).toBe(true);
      expect(isPublicDomainRoute("/p/pretty-name-with-dashes")).toBe(true);
      expect(isPublicDomainRoute("/p/survey_id_with_underscores")).toBe(true);
      expect(isPublicDomainRoute("/p/abc123def456")).toBe(true);
    });

    test("should return false for malformed pretty URL survey routes", () => {
      expect(isPublicDomainRoute("/p/")).toBe(false);
      expect(isPublicDomainRoute("/p")).toBe(false);
      expect(isPublicDomainRoute("/pretty/123")).toBe(false);
    });

    test("should return true for client API routes", () => {
      expect(isPublicDomainRoute("/api/v1/client/something")).toBe(true);
      expect(isPublicDomainRoute("/api/v2/client/other")).toBe(true);
      expect(isPublicDomainRoute("/api/v1/client/env/actions")).toBe(true);
      expect(isPublicDomainRoute("/api/v2/client/env/responses")).toBe(true);
    });

    test("should return false for non-client API routes", () => {
      expect(isPublicDomainRoute("/api/v3/client/something")).toBe(false); // only v1 and v2 supported
      expect(isPublicDomainRoute("/api/client/something")).toBe(false);
      expect(isPublicDomainRoute("/api/v1/management/users")).toBe(false);
      expect(isPublicDomainRoute("/api/v1/integrations/webhook")).toBe(false);
    });

    test("should return false for admin-only routes", () => {
      expect(isPublicDomainRoute("/")).toBe(false);
      expect(isPublicDomainRoute("/environments/123")).toBe(false);
      expect(isPublicDomainRoute("/auth/login")).toBe(false);
      expect(isPublicDomainRoute("/setup/organization")).toBe(false);
      expect(isPublicDomainRoute("/organizations/123")).toBe(false);
      expect(isPublicDomainRoute("/product/settings")).toBe(false);
      expect(isPublicDomainRoute("/api/v1/management/users")).toBe(false);
      expect(isPublicDomainRoute("/api/v2/management/surveys")).toBe(false);
    });
  });

  describe("isAdminDomainRoute", () => {
    test("should return true for health endpoint (backward compatibility)", () => {
      expect(isAdminDomainRoute("/health")).toBe(true);
    });

    test("should return true for public storage routes (backward compatibility)", () => {
      expect(isAdminDomainRoute("/storage/env123/public/file.jpg")).toBe(true);
      expect(isAdminDomainRoute("/storage/abc-456/public/document.pdf")).toBe(true);
    });

    // Static assets are not handled by domain routing - middleware doesn't run on them

    test("should return true for admin routes", () => {
      expect(isAdminDomainRoute("/")).toBe(true);
      expect(isAdminDomainRoute("/environments/123")).toBe(true);
      expect(isAdminDomainRoute("/environments/123/surveys")).toBe(true);
      expect(isAdminDomainRoute("/auth/login")).toBe(true);
      expect(isAdminDomainRoute("/auth/signup")).toBe(true);
      expect(isAdminDomainRoute("/setup/organization")).toBe(true);
      expect(isAdminDomainRoute("/setup/team")).toBe(true);
      expect(isAdminDomainRoute("/organizations/123")).toBe(true);
      expect(isAdminDomainRoute("/organizations/123/settings")).toBe(true);
      expect(isAdminDomainRoute("/product/settings")).toBe(true);
      expect(isAdminDomainRoute("/product/features")).toBe(true);
      expect(isAdminDomainRoute("/api/v1/management/users")).toBe(true);
      expect(isAdminDomainRoute("/api/v2/management/surveys")).toBe(true);
      expect(isAdminDomainRoute("/api/v1/integrations/webhook")).toBe(true);
      expect(isAdminDomainRoute("/pipeline/jobs")).toBe(true);
      expect(isAdminDomainRoute("/random/route")).toBe(true);
    });

    test("should return false for public-only routes", () => {
      expect(isAdminDomainRoute("/s/survey123")).toBe(false);
      expect(isAdminDomainRoute("/s/survey-id-with-dashes")).toBe(false);
      expect(isAdminDomainRoute("/c/jwt-token")).toBe(false);
      expect(isAdminDomainRoute("/c/very-long-jwt-token-123")).toBe(false);
      expect(isAdminDomainRoute("/p/pretty123")).toBe(false);
      expect(isAdminDomainRoute("/p/pretty-name-with-dashes")).toBe(false);
      expect(isAdminDomainRoute("/api/v1/client/test")).toBe(false);
      expect(isAdminDomainRoute("/api/v2/client/other")).toBe(false);
    });

    test("should handle edge cases", () => {
      expect(isAdminDomainRoute("")).toBe(true);
      expect(isAdminDomainRoute("/unknown/path")).toBe(true); // unknown routes default to admin
    });
  });
});
