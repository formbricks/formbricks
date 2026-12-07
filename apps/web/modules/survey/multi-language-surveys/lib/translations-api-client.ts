import { parseV3ApiError } from "@/modules/api/lib/v3-client";
import type { TTranslationsPreviewRead } from "@/modules/survey/translations-excel/types";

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
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw await parseV3ApiError(response);
  return ((await response.json()) as { data: TTranslationsPreviewRead }).data;
};
