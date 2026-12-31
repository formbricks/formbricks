/**
 * Framework packages the API server bundle must not depend on, and the modules that still do.
 *
 * The API server runs API handlers without Next.js (ADR 0131). `pnpm build:api-server` fails when a
 * module outside this list imports one of these packages, and when a module on the list no longer
 * does: the list can only shrink. Remove an entry in the change that removes its import.
 */
export const FRAMEWORK_PACKAGES = /^(next($|\/)|@sentry\/nextjs$|better-auth\/next-js$)/;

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
