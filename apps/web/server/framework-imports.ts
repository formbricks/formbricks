/**
 * Framework packages the API server bundle must not depend on, and the modules that still do.
 *
 * The API server runs API handlers without Next.js (ADR 0131). `pnpm build:api-server` fails when a
 * module outside this list imports one of these packages, and when a module on the list no longer
 * does: the list can only shrink. Remove an entry in the change that removes its import.
 */
export const FRAMEWORK_PACKAGES = /^(next|@sentry\/nextjs|better-auth\/next-js)($|\/)/;

export const FRAMEWORK_IMPORT_ALLOWLIST: Record<string, readonly string[]> = {
  // The one place that reads the request through Next.js. The API server build replaces it.
  "next/headers": ["lib/request-scope/host.ts"],
  "next/server": [
    "lib/request-scope/host.ts",
    // Sets cookies on a NextResponse. Moves to the request scope's cookies with the auth group.
    "app/api/auth/sso/recovery/complete/route.ts",
  ],
  // `revalidatePath` after a write: the page cache lives in the Next.js process.
  "next/cache": [
    "app/api/internal/responses/lib/operations.ts",
    "app/api/internal/surveys/[surveyId]/lib/operations.ts",
  ],
  // `redirect` and `notFound` throw a Next.js control-flow error.
  "next/navigation": [
    "app/(app)/(onboarding)/lib/redirect-if-onboarding-complete.ts",
    "modules/ee/auth/saml/api/callback/route.ts",
    "modules/workspaces/lib/utils.ts",
  ],
  // Better Auth's plugin that writes cookies through `next/headers`.
  "better-auth/next-js": ["modules/auth/lib/auth.ts"],
  "@sentry/nextjs": [
    "app/lib/api/api-error-reporter.ts",
    "modules/auth/lib/better-auth-sentry-capture.ts",
    "modules/core/rate-limit/rate-limit.ts",
  ],
};

/** `next/server.js` and `next/server` are one package entry. */
const normalizePackage = (id: string): string => id.replace(/\.js$/, "");

/** The framework packages in the bundle, each with the modules that import it. */
const collectFrameworkImporters = (
  externals: ReadonlyMap<string, readonly string[]>
): Map<string, Set<string>> => {
  const found = new Map<string, Set<string>>();
  for (const [id, importers] of externals) {
    if (!FRAMEWORK_PACKAGES.test(id)) continue;
    const name = normalizePackage(id);
    found.set(name, new Set([...(found.get(name) ?? []), ...importers]));
  }
  return found;
};

/**
 * Compare what the bundle imports with the allowlist. Returns one line per difference; empty when the
 * two agree.
 */
export const checkFrameworkImports = (
  externals: ReadonlyMap<string, readonly string[]>,
  allowlist: Record<string, readonly string[]> = FRAMEWORK_IMPORT_ALLOWLIST
): string[] => {
  const found = collectFrameworkImporters(externals);

  const added = [...found].flatMap(([name, importers]) =>
    [...importers]
      .filter((importer) => !allowlist[name]?.includes(importer))
      .map((importer) => `${importer} imports ${name}: API code must not depend on it`)
  );
  const removed = Object.entries(allowlist).flatMap(([name, importers]) =>
    importers
      .filter((importer) => !found.get(name)?.has(importer))
      .map((importer) => `${importer} no longer imports ${name}: remove it from the allowlist`)
  );

  return [...added, ...removed].sort((a, b) => a.localeCompare(b));
};

/**
 * Frontend modules the bundle still contains: files in a page folder, components, and client modules.
 * API code reaching into them is the dependency this project removes, so the list can only shrink too.
 */
export const FRONTEND_MODULE_ALLOWLIST: readonly string[] = [
  // Data access that still lives beside the pages that first used it.
  "app/(app)/(onboarding)/lib/redirect-if-onboarding-complete.ts",
  "app/(app)/workspaces/[workspaceId]/lib/organization.ts",
  "app/(app)/workspaces/[workspaceId]/lib/workspace.ts",
  "app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-settings.ts",
  "app/(app)/workspaces/[workspaceId]/settings/account/profile/lib/user.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/example-responses-open-text.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/example-responses-persistence.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/example-responses-shared.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/example-responses.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/signature-summary.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/surveySummary.ts",
  "app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/utils.ts",
  // Email templates are React components rendered to HTML on the server.
  "modules/analysis/components/RatingSmiley/index.tsx",
  "modules/email/components/preview-email-template.tsx",
  "modules/email/index.tsx",
];

/** Folders under `app/` that hold API routes and their helpers, not pages. */
const API_APP_FOLDERS = /^app\/(api|storage|v1|\.well-known|health|lib|middleware)\//;

/** Whether a bundled module, by its path below `apps/web` and its source, belongs to the frontend. */
export const isFrontendModule = (path: string, code: string | null): boolean =>
  (path.startsWith("app/") && !API_APP_FOLDERS.test(path)) ||
  path.endsWith(".tsx") ||
  /^\s*(["'])use client\1/.test(code ?? "");

/** Compare the frontend modules in the bundle with the allowlist; empty when the two agree. */
export const checkFrontendModules = (
  bundled: readonly string[],
  allowlist: readonly string[] = FRONTEND_MODULE_ALLOWLIST
): string[] => {
  const added = bundled
    .filter((path) => !allowlist.includes(path))
    .map((path) => `${path} is frontend code: API code must not import it`);
  const removed = allowlist
    .filter((path) => !bundled.includes(path))
    .map((path) => `${path} is no longer in the bundle: remove it from the allowlist`);
  return [...added, ...removed].sort((a, b) => a.localeCompare(b));
};
