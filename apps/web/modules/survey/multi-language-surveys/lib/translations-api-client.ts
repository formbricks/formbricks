import { parseV3ApiError } from "@/modules/api/lib/v3-client";
import type { TTranslationsPreviewRead } from "@/modules/survey/translations-excel/types";

/**
 * The preview route parses and sanitizes a file up to its own 120 s deadline, so the client waits the
 * same span; the repo's 15 s mutation default would abort a within-limits workbook the server accepts.
 */
const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * The translations preview call (ENG-4009). `sendApiRequest` JSON-encodes its body, so this one uses
 * `fetch` with `FormData` directly; both surfaces answer with the same RFC 9457 problem shape.
 */
export const uploadTranslationsFile = async ({
  surveyId,
  file,
  signal,
}: {
  surveyId: string;
  file: File;
  signal?: AbortSignal;
}): Promise<TTranslationsPreviewRead> => {
  const body = new FormData();
  body.append("file", file);

  const response = await fetch(`/api/internal/surveys/${encodeURIComponent(surveyId)}/translations/preview`, {
    method: "POST",
    body,
    cache: "no-store",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)])
      : AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw await parseV3ApiError(response);
  return ((await response.json()) as { data: TTranslationsPreviewRead }).data;
};
