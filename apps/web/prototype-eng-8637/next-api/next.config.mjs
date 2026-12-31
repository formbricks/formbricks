// PROTOTYPE (ENG-8637), throwaway. Second Next.js app that serves only API routes, importing apps/web's code.
// The subset of apps/web/next.config.mjs a route handler needs; no pages, no proxy.ts, no instrumentation.
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  typescript: { ignoreBuildErrors: true },
  poweredByHeader: false,
  compiler: {
    defineServer: {
      FORMBRICKS_DEVELOPMENT_LICENSES:
        process.env.NODE_ENV === "development" || process.env.E2E_TESTING === "1",
    },
  },
  serverExternalPackages: [
    "@authzed/authzed-node",
    "@aws-sdk",
    "@grpc/grpc-js",
    "@opentelemetry/api",
    "@opentelemetry/instrumentation",
    "@prisma/instrumentation",
    "bullmq",
    "ioredis",
    "lightningcss",
    "pino",
    "pino-pretty",
    "pino-opentelemetry-transport",
    "posthog-node",
    "typeorm",
  ],
  transpilePackages: ["@formbricks/database", "@formbricks/workflows"],
};

export default nextConfig;
