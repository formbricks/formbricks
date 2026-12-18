type THeadersLike = Pick<Headers, "get">;

/**
 * The key sent in `x-api-key`, which wins over a Bearer token. Envoy keys its API-key rate limits on this
 * header alone, so the app's Envoy mirror reads it here too (ENG-8025).
 */
export const getApiKeyHeader = (headers: THeadersLike): string | null => {
  const apiKey = headers.get("x-api-key")?.trim() ?? "";
  return apiKey.length > 0 ? apiKey : null;
};
