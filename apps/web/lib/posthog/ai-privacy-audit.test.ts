import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

// Ties every @posthog/ai version change to a privacy re-audit of lib/posthog/server.ts (ENG-2526).
//
// server.ts's `stripAiError` is a denylist: it removes the one property known to leak content under
// `posthogPrivacyMode` (`$ai_error`, which stringifies the provider error, prompt included). A new
// content-bearing `$ai_*` property added upstream would ship to PostHog until someone re-read the SDK,
// so this test fails on any version other than the one last audited. Bump the baseline only after
// working through the checklist in the failure message.

const REVIEWED_POSTHOG_AI_VERSION = "8.5.0";

const RE_AUDIT_CHECKLIST = `@posthog/ai changed from the privacy-audited ${REVIEWED_POSTHOG_AI_VERSION}. Before accepting it, re-audit apps/web/lib/posthog/server.ts (stripAiError):
  1. In node_modules/@posthog/ai/dist/vercel/index.mjs, list every "$ai_*" property the new build emits.
  2. For each one, check whether posthogPrivacyMode gates it; any ungated property that can carry prompt,
     response, tool or user content must be stripped in stripAiError.
  3. Check the provider-error path: is $ai_error still built from the raw error (stringifyError), or has
     upstream privacy-gated it? Keep stripping it unless it no longer carries content.
  4. Update REVIEWED_POSTHOG_AI_VERSION in apps/web/lib/posthog/ai-privacy-audit.test.ts and record the
     audit in the PR.`;

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..", "..");

interface WebManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface Lockfile {
  importers?: Record<
    string,
    { dependencies?: Record<string, { specifier: string; version: string }> } | undefined
  >;
}

interface PosthogAiPin {
  manifestSpecifier: string | undefined;
  lockSpecifier: string | undefined;
  lockVersion: string | undefined;
}

const readPosthogAiPin = (manifest: WebManifest, lockfile: Lockfile): PosthogAiPin => {
  const lockEntry = lockfile.importers?.["apps/web"]?.dependencies?.["@posthog/ai"];
  return {
    manifestSpecifier: manifest.dependencies?.["@posthog/ai"] ?? manifest.devDependencies?.["@posthog/ai"],
    lockSpecifier: lockEntry?.specifier,
    // pnpm appends the resolved peers in parentheses: "8.5.0(@ai-sdk/provider@3.0.12)(…)".
    lockVersion: lockEntry?.version.split("(")[0],
  };
};

/** Returns the pin fields that differ from the audited version, empty when the pin is still audited. */
const findUnauditedPinFields = (pin: PosthogAiPin): string[] =>
  Object.entries(pin)
    .filter(([, value]) => value !== REVIEWED_POSTHOG_AI_VERSION)
    .map(([field, value]) => `${field}: ${String(value)}`);

const readRepoPin = (): PosthogAiPin => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "apps", "web", "package.json"), "utf-8")
  ) as WebManifest;
  const lockfile = parse(fs.readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf-8")) as Lockfile;
  return readPosthogAiPin(manifest, lockfile);
};

describe("@posthog/ai privacy audit guard", () => {
  test("the web app's @posthog/ai pin and lockfile resolution match the privacy-audited version", () => {
    expect(findUnauditedPinFields(readRepoPin()), RE_AUDIT_CHECKLIST).toEqual([]);
  });

  test("flags a bumped version in the manifest and the lockfile", () => {
    const pin = readPosthogAiPin(
      { dependencies: { "@posthog/ai": "8.6.0" } },
      {
        importers: {
          "apps/web": {
            dependencies: {
              "@posthog/ai": { specifier: "8.6.0", version: "8.6.0(@ai-sdk/provider@3.0.12)" },
            },
          },
        },
      }
    );

    expect(findUnauditedPinFields(pin)).toEqual([
      "manifestSpecifier: 8.6.0",
      "lockSpecifier: 8.6.0",
      "lockVersion: 8.6.0",
    ]);
  });

  test("flags a range specifier, which lets the lockfile drift to an unaudited version", () => {
    const pin = readPosthogAiPin(
      { dependencies: { "@posthog/ai": "^8.5.0" } },
      {
        importers: {
          "apps/web": {
            dependencies: { "@posthog/ai": { specifier: "^8.5.0", version: "8.5.0" } },
          },
        },
      }
    );

    expect(findUnauditedPinFields(pin)).toEqual(["manifestSpecifier: ^8.5.0", "lockSpecifier: ^8.5.0"]);
  });

  test("flags a dependency that is missing from the manifest or the lockfile", () => {
    expect(findUnauditedPinFields(readPosthogAiPin({}, {}))).toEqual([
      "manifestSpecifier: undefined",
      "lockSpecifier: undefined",
      "lockVersion: undefined",
    ]);
  });
});
