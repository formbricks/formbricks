import { describe, expect, test } from "vitest";
import { PROTECTED_ROUTE_PREFIXES } from "@/app/middleware/endpoint-validator";
import {
  type TCspHosts,
  type TCspRouteProfile,
  buildContentSecurityPolicy,
  buildReportOnlyPolicy,
  createCspNonce,
  getCspRoute,
} from "./content-security-policy";

const NO_HOSTS: TCspHosts = { appOrigins: [], storageOrigins: [], sentryOrigins: [], loopbackOrigins: [] };

const parse = (policy: string): Map<string, string[]> =>
  new Map(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    })
  );

const build = (
  profile: TCspRouteProfile,
  {
    isDevelopment = false,
    hosts = NO_HOSTS,
    runsCustomHeadScripts = true,
  }: { isDevelopment?: boolean; hosts?: TCspHosts; runsCustomHeadScripts?: boolean } = {}
) =>
  parse(
    buildContentSecurityPolicy({
      nonce: "abc123==",
      route: { profile, frameAncestors: "'self'" },
      hosts,
      isDevelopment,
      runsCustomHeadScripts,
    })
  );

const PROFILES: TCspRouteProfile[] = ["signedOut", "signedIn", "editor", "survey"];

describe("createCspNonce", () => {
  test("is 128 random bits, base64-encoded, and new every time", () => {
    const nonces = new Set(Array.from({ length: 50 }, createCspNonce));
    expect(nonces.size).toBe(50);
    for (const nonce of nonces) expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});

describe("buildContentSecurityPolicy", () => {
  test.each(PROFILES)("runs %s scripts only with the nonce, and lets them load the rest", (profile) => {
    expect(build(profile).get("script-src")).toEqual(["'self'", "'nonce-abc123=='", "'strict-dynamic'"]);
  });

  test.each(PROFILES)("applies %s style elements only with the nonce", (profile) => {
    const styleSources = build(profile).get("style-src");
    expect(styleSources).toContain("'nonce-abc123=='");
    expect(styleSources).not.toContain("'unsafe-inline'");
    // Server-rendered style props cannot carry a nonce.
    expect(build(profile).get("style-src-attr")).toEqual(["'unsafe-inline'"]);
  });

  test("allows no whole scheme or wildcard on pages without survey content", () => {
    for (const [name, sources] of build("signedOut")) {
      expect(sources, name).not.toContain("https:");
      expect(sources, name).not.toContain("http:");
      expect(sources, name).not.toContain("*");
    }
  });

  test("allows survey images from any HTTPS host where survey content is shown, and nothing else", () => {
    const workspace = build("signedIn");
    expect(workspace.get("img-src")).toContain("https:");
    for (const [name, sources] of [...workspace].filter(([directive]) => directive !== "img-src")) {
      expect(sources, name).not.toContain("https:");
    }
  });

  test("lets the survey editor also frame any HTTPS host, for a Cal.com question's own host", () => {
    const editor = build("editor");
    expect(editor.get("frame-src")).toContain("https:");
    expect(editor.get("img-src")).toContain("https:");
    expect(editor.get("connect-src")).not.toContain("https:");
  });

  test("lets the Plain chat load the fonts it ships", () => {
    expect(build("signedIn").get("font-src")).toContain("https://chat.cdn-plain.com");
  });

  test("lets public surveys reach the hosts their authors choose, but never for scripts or styles", () => {
    const survey = build("survey");
    for (const name of ["img-src", "connect-src", "frame-src"]) {
      expect(survey.get(name), name).toContain("https:");
    }
    for (const name of ["script-src", "style-src", "font-src", "media-src", "default-src"]) {
      expect(survey.get(name), name).not.toContain("https:");
    }
  });

  test("lets surveys send requests to any host only where custom head scripts run", () => {
    const cloud = build("survey", { runsCustomHeadScripts: false });
    expect(cloud.get("connect-src")).not.toContain("https:");
    // Spam protection has to keep working without the wildcard.
    expect(cloud.get("connect-src")).toContain("https://www.google.com/recaptcha/");
    // Survey images and a Cal.com host the author sets do not depend on custom head scripts.
    expect(cloud.get("img-src")).toContain("https:");
    expect(cloud.get("frame-src")).toContain("https:");
  });

  test.each(PROFILES)("keeps the %s policy's fixed directives", (profile) => {
    const policy = build(profile);
    expect(policy.get("default-src")).toEqual(["'self'"]);
    // Sentry Session Replay compresses in a blob: worker (ENG-3194).
    expect(policy.get("worker-src")).toEqual(["'self'", "blob:"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'self'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'self'"]);
  });

  test("allows the configured app, storage and Sentry origins where the browser uses them", () => {
    const policy = build("signedOut", {
      hosts: {
        appOrigins: ["https://surveys.example.com"],
        storageOrigins: ["https://files.example.com"],
        sentryOrigins: ["https://o1.ingest.sentry.io"],
        loopbackOrigins: [],
      },
    });
    expect(policy.get("connect-src")).toEqual(
      expect.arrayContaining([
        "https://surveys.example.com",
        "https://files.example.com",
        "https://o1.ingest.sentry.io",
      ])
    );
    expect(policy.get("img-src")).toEqual(
      expect.arrayContaining(["https://surveys.example.com", "https://files.example.com"])
    );
    expect(policy.get("frame-src")).toContain("https://surveys.example.com");
  });

  test("lets development run React's eval and unnonced dev styles", () => {
    const policy = build("signedOut", { isDevelopment: true });
    expect(policy.get("script-src")).toContain("'unsafe-eval'");
    expect(policy.get("style-src")).toContain("'unsafe-inline'");
    expect(policy.get("style-src")).not.toContain("'nonce-abc123=='");
  });
});

describe("buildReportOnlyPolicy", () => {
  const reportOnly = (profile: TCspRouteProfile, runsCustomHeadScripts: boolean, isDevelopment = false) =>
    buildReportOnlyPolicy({
      route: { profile, frameAncestors: "'self'" },
      isDevelopment,
      runsCustomHeadScripts,
    });

  test.each(PROFILES)("asks for Trusted Types on %s pages of Formbricks Cloud", (profile) => {
    expect(reportOnly(profile, false)).toBe("require-trusted-types-for 'script'");
  });

  test("leaves out the survey pages that run custom head scripts, and development", () => {
    expect(reportOnly("survey", true)).toBeUndefined();
    expect(reportOnly("signedIn", true)).toBeDefined();
    expect(reportOnly("signedOut", false, true)).toBeUndefined();
  });
});

describe("getCspRoute", () => {
  // `/environments` only holds legacy redirects.
  test.each(PROTECTED_ROUTE_PREFIXES.filter((prefix) => prefix !== "/environments"))(
    "gives the pages under %s, which need a session, the signed-in policy",
    (prefix) => {
      expect(getCspRoute(`${prefix}/x`).profile).toBe("signedIn");
    }
  );

  test.each([
    ["/", "signedIn", "'self'"],
    ["/auth/login", "signedOut", "'self'"],
    ["/auth/signup", "signedOut", "'self'"],
    ["/auth/forgot-password", "signedOut", "'self'"],
    ["/setup/intro", "signedOut", "'self'"],
    ["/sso-recovery/confirm", "signedOut", "'none'"],
    ["/workspaces/ws1/surveys", "signedIn", "'self'"],
    ["/workspaces/ws1/surveys/s1/edit", "editor", "'self'"],
    ["/workspaces/ws1/surveys/s1/preview", "survey", "'self'"],
    ["/Workspaces/ws1/Surveys/s1/Preview", "survey", "'self'"],
    ["/workspaces/ws1/surveys/s1/preview/x", "signedIn", "'self'"],
    ["/workspaces/ws1/surveys/s1/summary", "signedIn", "'self'"],
    ["/workspaces/ws1/surveys/s1/edit/x", "signedIn", "'self'"],
    ["/organizations/org1/settings/brand-kits", "signedIn", "'self'"],
    ["/account/settings/profile", "signedIn", "'self'"],
    ["/invite", "signedIn", "'self'"],
    ["/setup/organization/create", "signedIn", "'self'"],
    ["/Organizations/org1/settings/brand-kits", "signedIn", "'self'"],
    ["/Workspaces/w1/Surveys/s1/Edit", "editor", "'self'"],
    ["/SSO-recovery", "signedOut", "'none'"],
    ["/s/survey1", "survey", "*"],
    ["/S/survey1", "survey", "*"],
    ["/c/token", "survey", "*"],
    ["/i/aB3dE5gH7jK9mN1pQ3sT5v", "survey", "*"],
    ["/preview/aB3dE5gH7jK9mN1pQ3sT5v", "survey", "'self'"],
    ["/p/pretty-slug", "signedOut", "'self'"],
    // Prefixes only match whole segments.
    ["/sso-recoveryx", "signedOut", "'self'"],
    ["/share/x", "signedOut", "'self'"],
    ["/workspacesx", "signedOut", "'self'"],
    ["/setup/organizations", "signedOut", "'self'"],
  ])("%s gets the %s profile, framable by %s", (pathname, profile, frameAncestors) => {
    expect(getCspRoute(pathname)).toEqual({ profile, frameAncestors });
  });
});
