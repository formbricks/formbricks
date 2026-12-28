import "server-only";
import { WEBAPP_URL } from "@/lib/constants";
import { getPublicDomain } from "@/lib/getPublicUrl";
import { hasDotSegment, hasEncodedPathSeparator, parseStorageFileUrl } from "@/modules/storage/utils";

/**
 * Whether a Pop-up's Image or Section photo `url` is a file uploaded to this instance for the creative's
 * workspace: a public storage URL of that workspace (`/storage/{workspaceId}/public/…`), relative as an
 * upload returns it, or absolute on one of `origins` (this instance's app and public URLs). Anything else,
 * an external URL, a `data:` URL, another workspace's file or a private one, is refused. So is a path
 * that a browser would resolve elsewhere than it reads: a `.` or `..` segment, an encoded `.`, `/` or
 * `\`, or a backslash (`/storage/A/public/../../B/public/x.png` is workspace B's file).
 */
export const isWorkspaceUploadUrl = (
  url: string,
  workspaceId: string,
  origins: readonly string[]
): boolean => {
  if (url.includes("\\") || hasDotSegment(url) || hasEncodedPathSeparator(url)) return false;
  if (!url.startsWith("/storage/")) {
    const parsed = URL.parse(url);
    if (!parsed || !origins.includes(parsed.origin)) return false;
  }
  const file = parseStorageFileUrl(url);
  return file?.accessType === "public" && file.storageId === workspaceId;
};

/** This instance's own origins an absolute upload URL may carry. */
export const getInstanceOrigins = (): string[] =>
  [WEBAPP_URL, getPublicDomain()].flatMap((value) => {
    const parsed = value ? URL.parse(value) : null;
    return parsed ? [parsed.origin] : [];
  });
