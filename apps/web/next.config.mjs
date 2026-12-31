import { withSentryConfig } from "@sentry/nextjs";
import createJiti from "jiti";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
// Single source of truth for image-optimizer hosts (ENG-1678); shared with the runtime
// `isExternalImageSrc` check in lib/image-hosts.ts so remotePatterns and the per-<Image>
// `unoptimized` decision can never drift apart.
import { LOOPBACK_HOSTS, OPTIMIZABLE_IMAGE_HOSTS } from "./lib/optimizable-image-hosts.mjs";
import { getHeaders } from "./next-config/headers.mjs";

const jiti = createJiti(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
jiti("./lib/env");

// NOTE: every `process.env.*` read in this file shapes the build output and MUST be listed in the
// `build.env` array of apps/web/turbo.json — the web build's own task config since ENG-1682, not the
// root turbo.json — so Turborepo hashes it into the cache key. Adding a read here without updating
// that file serves stale cached builds — from the local Turbo cache and the CI build-output cache
// alike. Enforced by lib/turbo-build-env.test.ts. Read env vars directly (`process.env.<NAME>` or
// `process.env["<NAME>"]`), not via destructuring, so that guardrail can detect them.
/** @type {import('next').NextConfig} */

const nextConfig = {
  deploymentId: process.env.FORMBRICKS_DEPLOYMENT_ID || undefined,
  assetPrefix: process.env.ASSET_PREFIX_URL || undefined,
  allowedDevOrigins: process.env.NODE_ENV === "production" ? undefined : LOOPBACK_HOSTS,
  basePath: process.env.BASE_PATH || undefined,
  output: "standalone",
  // Inline a server-only constant. A release must never opt in via runtime environment variables.
  compiler: {
    defineServer: {
      FORMBRICKS_DEVELOPMENT_LICENSES:
        require("./package.json").version === "0.0.0" &&
        (process.env.NODE_ENV === "development" || process.env.E2E_TESTING === "1"),
    },
  },
  // `pnpm build` runs type generation and every bounded TypeScript scope first. Repeating the
  // same source as one Next.js type-checking program exhausts the supported 8 GB build heap.
  typescript: { ignoreBuildErrors: true },
  poweredByHeader: false,
  // The Webhook Secret URL token is a credential (ADR 0057); keep `next dev`'s request log from
  // printing it. Production never logs incoming requests.
  logging: {
    incomingRequests: { ignore: [/\/api\/v3\/workflows\/[^/]+\/webhook\/[^/]+$/] },
  },
  // Enable source maps only when uploading to Sentry (CI/production); skip for faster local builds
  productionBrowserSourceMaps: !!process.env.SENTRY_AUTH_TOKEN,
  serverExternalPackages: [
    "@authzed/authzed-node",
    "@aws-sdk",
    "@grpc/grpc-js",
    "@opentelemetry/api",
    "@opentelemetry/exporter-metrics-otlp-http",
    "@opentelemetry/exporter-prometheus",
    "@opentelemetry/exporter-trace-otlp-http",
    "@opentelemetry/instrumentation",
    "@opentelemetry/instrumentation-aws-sdk",
    "@opentelemetry/instrumentation-grpc",
    "@opentelemetry/instrumentation-http",
    "@opentelemetry/instrumentation-ioredis",
    "@opentelemetry/instrumentation-pino",
    "@opentelemetry/instrumentation-redis",
    "@opentelemetry/instrumentation-runtime-node",
    "@opentelemetry/instrumentation-undici",
    "@opentelemetry/resources",
    "@opentelemetry/sdk-metrics",
    "@opentelemetry/sdk-node",
    "@opentelemetry/sdk-trace-base",
    "@opentelemetry/semantic-conventions",
    "@prisma/instrumentation",
    "bullmq",
    "ioredis",
    // Custom CSS processor (modules/custom-css/processor): loads a native binary per platform.
    "lightningcss",
    "pino",
    "pino-pretty",
    "pino-opentelemetry-transport",
    "posthog-node",
    "typeorm",
  ],
  // Jackson is configured exclusively with PostgreSQL (modules/ee/auth/saml/lib/jackson.ts).
  // TypeORM's lazy SQL Server driver traces unused mssql/tedious code and vulnerable sprintf-js.
  outputFileTracingExcludes: {
    "/*": ["../../**/node_modules/{mssql,tedious,sprintf-js}/**/*"],
  },
  outputFileTracingIncludes: {
    "/api/auth/**/*": ["../../node_modules/jose/**/*"],
    // pino loads transport code in worker threads via dynamic require() — the file tracer
    // only traces static imports and misses these runtime-loaded files.
    // Include the full pino package (worker.js needs transport-stream.js, etc.)
    // and its transport targets with their dependencies.
    "/*": [
      "../../node_modules/pino/**/*",
      "../../node_modules/pino-opentelemetry-transport/**/*",
      "../../node_modules/pino-abstract-transport/**/*",
      "../../node_modules/otlp-logger/**/*",
      // lightningcss picks its native package at runtime (require of "lightningcss-<platform>"),
      // which the tracer cannot follow; only the package matching the build's platform/libc is
      // installed (glibc in the Debian image), so the wildcard copies exactly that one.
      "../../node_modules/lightningcss/**/*",
      "../../node_modules/lightningcss-*/**/*",
      "../../node_modules/detect-libc/**/*",
    ],
  },
  turbopack: {},
  // Memoizes components and hooks at build time (ENG-1271). A component it cannot prove safe is left as
  // written. The react/* rules in oxlint.config.ts check the assumptions it makes about the rest.
  // The memoization guarantee is pinned because its default can change between compiler versions.
  reactCompiler: { environment: { enablePreserveExistingMemoizationGuarantees: true } },
  experimental: {
    // With patches/next@16.4.5.patch applied, Next clones no request body for proxy.ts or for an external
    // rewrite such as the PostHog /ingest proxy (ENG-3972), so this only bounds the body Next hands an
    // edge-runtime function, and this app has none. Kept as the fallback for a Next without the patch, which
    // would clone again and cut bodies off at this size, so the import routes keep their limits below it.
    proxyClientMaxBodySize: "16mb",
  },
  transpilePackages: ["@formbricks/database", "@formbricks/workflows"],
  images: {
    // Optimize image processing to reduce CPU time and prevent timeouts
    deviceSizes: [640, 750, 828, 1080, 1200, 1920], // Removed 3840 to avoid processing huge images
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384], // Standard sizes for smaller images
    formats: ["image/webp"], // WebP is faster to process and smaller than JPEG/PNG
    minimumCacheTTL: 60, // Cache optimized images for at least 60 seconds
    dangerouslyAllowSVG: true, // Allow SVG images
    // Only universal provider/CDN hosts are optimized (ENG-1678). Same-origin `/storage/...` uploads
    // are relative paths (local images, always optimized) and need no entry; the deployment's own
    // domain is intentionally NOT listed since the same build serves every domain. Arbitrary
    // user-provided external URLs are rendered `unoptimized` (see lib/image-hosts.ts) instead of
    // being allowlisted, so the optimizer never acts as an open proxy.
    remotePatterns: OPTIMIZABLE_IMAGE_HOSTS.map((hostname) => ({
      protocol: LOOPBACK_HOSTS.includes(hostname) ? "http" : "https",
      hostname,
    })),
  },
  async redirects() {
    return [
      {
        source: "/api/v1/surveys",
        destination: "/api/v1/management/surveys",
        permanent: true,
      },
      {
        source: "/api/v1/responses",
        destination: "/api/v1/management/responses",
        permanent: true,
      },
      {
        source: "/api/v1/me",
        destination: "/api/v1/management/me",
        permanent: true,
      },
      // Response emails, including ones already sent, carry the opt-out in the query.
      // Keep plain notification settings in the desktop shell.
      ...["type", "elementId"].map((key) => ({
        source: "/account/settings/notifications",
        has: [{ type: "query", key }],
        destination: "/account/notification-opt-out",
        permanent: false,
      })),
      // Redirect old project URLs to new workspace URLs
      {
        source: "/environments/:environmentId/project/:path*",
        destination: "/environments/:environmentId/workspace/:path*",
        permanent: true,
      },
      {
        source: "/organizations/:organizationId/projects/new/:path*",
        destination: "/organizations/:organizationId/workspaces/new/:path*",
        permanent: true,
      },
      {
        source: "/projects/:projectId",
        destination: "/workspaces/:projectId",
        permanent: true,
      },
      // Redirect old workspace-scoped account settings to the account-scoped routes.
      {
        source: "/workspaces/:workspaceId/settings/account",
        destination: "/account/settings/profile",
        permanent: true,
      },
      {
        source: "/workspaces/:workspaceId/settings/account/:path*",
        destination: "/account/settings/:path*",
        permanent: true,
      },
      // Old workspace-scoped org settings need workspaceId -> organizationId resolution, so they go
      // through a server route shim (not a static redirect). Non-permanent: the target is resolved
      // at request time.
      {
        source: "/workspaces/:workspaceId/settings/organization",
        destination: "/legacy-organization-settings/:workspaceId",
        permanent: false,
      },
      {
        source: "/workspaces/:workspaceId/settings/organization/:path*",
        destination: "/legacy-organization-settings/:workspaceId/:path*",
        permanent: false,
      },
    ];
  },
  headers: getHeaders,
  async rewrites() {
    const posthogRewrites = process.env.POSTHOG_KEY
      ? [
          {
            source: "/ingest/static/:path*",
            destination: "https://eu-assets.i.posthog.com/static/:path*",
          },
          {
            source: "/ingest/:path*",
            destination: "https://eu.i.posthog.com/:path*",
          },
        ]
      : [];
    return [
      ...posthogRewrites,
      {
        source: "/api/v2/organizations/:organizationId/project-teams",
        destination: "/api/v2/organizations/:organizationId/workspace-teams",
      },
    ];
  },
  env: {
    NEXTAUTH_URL: process.env.NEXTAUTH_URL, // TODO: Remove this once we have a proper solution for the base path
    // `assetPrefix` above is fixed at build time, so the page CSP (lib/csp) reads the same build value
    // rather than whatever the runtime environment holds.
    ASSET_PREFIX_URL: process.env.ASSET_PREFIX_URL,
  },
};

// set actions allowed origins
if (process.env.WEBAPP_URL) {
  nextConfig.experimental.serverActions = {
    allowedOrigins: [process.env.WEBAPP_URL.replace(/https?:\/\//, "")],
    bodySizeLimit: "2mb",
  };
}

// Build-time release identifier, derived exactly the way the runtime `SENTRY_RELEASE` is
// derived in lib/constants.ts. CI bumps apps/web/package.json to the release version before
// the image build (.github/actions/build-candidate-image), so the release the
// artifacts are uploaded under and the release the events are tagged with always agree.
// It doubles as the "is this an official release build?" signal below: only CI bumps this
// file, so an unbumped 0.0.0 means a local or self-hosted build.
const sentryRelease = (() => {
  try {
    const { version } = require("./package.json");
    return version && version !== "0.0.0" ? `${version}` : undefined;
  } catch {
    return undefined;
  }
})();

const sentryOptions = {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options
  // Production ingests into formbricks/formbricks (EU). "formbricks-cloud" lives in a
  // different org (formbricks-us), so uploads were rejected with "projects are invalid".
  project: "formbricks",
  org: "formbricks",

  // Enable logging to debug sourcemap generation issues
  silent: false,

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Automatically tree-shake Sentry logger statements to reduce bundle size
  disableLogger: false,

  sourcemaps: {
    // The SDK documents this as defaulting to true, but it only applies that default on the
    // same path that turns `productionBrowserSourceMaps` on for you — and line 57 already
    // sets that explicitly, so the SDK bails out first. Without this the generated .map
    // files stay in the image and are served publicly.
    deleteSourcemapsAfterUpload: true,

    // Only an official release build uploads. A local or self-hosted build carries 0.0.0, and
    // its token either has no access to this org (so the upload fails) or does (so a laptop
    // would create a git-SHA release in our production project). "disable-upload" skips the
    // upload while still injecting Debug IDs — `true` would skip those too, which would leave
    // the image unsymbolicatable and defeat the point of the read-secrets.sh change. The
    // string is honoured by the underlying bundler plugin; @sentry/nextjs types the field as
    // boolean, so re-verify this if the SDK is upgraded.
    disable: sentryRelease ? false : "disable-upload",
  },

  release: { name: sentryRelease },

  // The plugin's default is to log an upload failure and leave the build green, which is why
  // a wrong project slug went unnoticed for two years. On a release build, fail instead: an
  // image whose source maps never uploaded produces unreadable production stack traces.
  errorHandler: sentryRelease
    ? (err) => {
        throw err;
      }
    : undefined,
};

// Always enable Sentry plugin to inject Debug IDs
// Runtime Sentry reporting still depends on DSN being set via environment variables
const exportConfig = process.env.SENTRY_AUTH_TOKEN ? withSentryConfig(nextConfig, sentryOptions) : nextConfig;

export default exportConfig;
