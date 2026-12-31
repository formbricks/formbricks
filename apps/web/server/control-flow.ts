/**
 * `redirect()` and `notFound()` from `next/navigation` do their work by throwing an error that Next.js
 * recognises by its `digest`. A few modules shared with pages still call them, so the API server reads
 * the same digest and answers as a Next.js route handler does: an empty response with the status, and
 * `Location` for a redirect.
 */

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([303, 307, 308]);
const HTTP_FALLBACK_STATUSES: ReadonlySet<number> = new Set([401, 403, 404]);

const readDigest = (error: unknown): string | null => {
  if (typeof error !== "object" || error === null || !("digest" in error)) return null;
  return typeof error.digest === "string" ? error.digest : null;
};

/** The response a thrown Next.js control-flow error stands for, or null for any other error. */
export const toControlFlowResponse = (error: unknown): Response | null => {
  const parts = readDigest(error)?.split(";");
  if (!parts) return null;

  // `NEXT_REDIRECT;<push|replace>;<url>;<status>;` — the URL may itself contain `;`.
  if (parts[0] === "NEXT_REDIRECT") {
    const status = Number(parts.at(-2));
    const location = parts.slice(2, -2).join(";");
    if (location === "" || !REDIRECT_STATUSES.has(status)) return null;
    return new Response(null, { status, headers: { location } });
  }

  // `NEXT_HTTP_ERROR_FALLBACK;<status>`
  if (parts[0] === "NEXT_HTTP_ERROR_FALLBACK") {
    const status = Number(parts[1]);
    return HTTP_FALLBACK_STATUSES.has(status) ? new Response(null, { status }) : null;
  }
  return null;
};
