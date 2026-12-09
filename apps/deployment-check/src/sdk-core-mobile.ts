import { createHash } from "node:crypto";
import { z } from "zod";
import { type TApiResponse } from "./api-client.ts";

// What mobile shells download (ADR 0071): the manifest at /js/sdk/mobile.json names each SDK Core copy
// by its SHA-256, and a shell runs a copy only when its bytes match.

// SDK Core's publish step writes this shape (packages/sdk-core/src/publish/publish-mobile-file.ts); a test
// in sdk-core-mobile.test.ts fails when the two drift.
export const ZManifest = z.object({
  copies: z
    .array(
      z.object({
        protocol: z.number().int().positive(),
        version: z.string().min(1),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        url: z.string().min(1),
      })
    )
    .min(1),
});

export type TMobileManifest = z.infer<typeof ZManifest>;

/**
 * The manifest with each copy's URL resolved against the manifest's own URL, or the problem with it.
 * A copy on another origin is a problem: shells only download from the server they were set up with.
 */
export const readMobileManifest = (
  response: TApiResponse,
  manifestUrl: string
): TMobileManifest | { problem: string } => {
  if (response.status !== 200) return { problem: `returned HTTP ${response.status}` };
  const parsed = ZManifest.safeParse(response.json);
  if (!parsed.success) return { problem: "returned something that is not the SDK Core manifest" };

  const { origin } = new URL(manifestUrl);
  const unparsable = parsed.data.copies.find((copy) => !URL.canParse(copy.url, manifestUrl));
  if (unparsable) return { problem: `names a file at an invalid URL (${unparsable.url})` };
  const copies = parsed.data.copies.map((copy) => ({ ...copy, url: new URL(copy.url, manifestUrl).href }));
  const elsewhere = copies.find((copy) => new URL(copy.url).origin !== origin);
  if (elsewhere) return { problem: `names a file on another origin (${new URL(elsewhere.url).origin})` };
  return { copies };
};

/** Why the downloaded file is not the copy the manifest names, or `undefined` when it is. */
export const describeMobileFileProblem = (
  file: { status: number; bytes: Buffer },
  sha256: string
): string | undefined => {
  if (file.status !== 200) return `returned HTTP ${file.status}`;
  const actual = createHash("sha256").update(file.bytes).digest("hex");
  if (actual !== sha256) return `has SHA-256 ${actual}, but the manifest names ${sha256}`;
  return undefined;
};
