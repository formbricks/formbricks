import { getContentDispositionFileName } from "@/lib/utils/file-download";
import { parseV3ApiError } from "./v3-client";

export type TApiFile = { blob: Blob; fileName: string };

/**
 * A file an API route builds, fetched rather than linked: a refusal (a rate limit, something the caller can
 * no longer see) is problem JSON, which a plain download link would save as the file. Thrown as a
 * `V3ApiError` then; on success, the body and the file name the server gave it, else `fallbackFileName`.
 */
export const fetchApiFile = async (
  url: string,
  { fallbackFileName, signal }: { fallbackFileName: string; signal?: AbortSignal }
): Promise<TApiFile> => {
  const response = await fetch(url, { method: "GET", cache: "no-store", signal });
  if (!response.ok) throw await parseV3ApiError(response);
  return {
    blob: await response.blob(),
    fileName: getContentDispositionFileName(response.headers.get("Content-Disposition")) ?? fallbackFileName,
  };
};
