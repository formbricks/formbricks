import "server-only";

// Hub's JSON encoder can HTML-escape each byte of a valid 256 KiB document sixfold.
export const TAXONOMY_CONTEXT_RESPONSE_BYTES = 2_097_152;

export class HubContextResponseLimitError extends Error {
  constructor() {
    super("Taxonomy context response exceeded its byte limit");
    this.name = "HubContextResponseLimitError";
  }
}

/** Runs below the SDK's retry/body buffering, preserving its authentication and retry policy. */
export const fetchHubWithContextLimit: typeof fetch = async (input, init) => {
  const response = await globalThis.fetch(input, init);
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  const url = input instanceof Request ? input.url : String(input);
  if (method.toUpperCase() !== "PUT" || !new URL(url).pathname.endsWith("/v1/taxonomy/context"))
    return response;
  if (Number(response.headers.get("content-length") ?? 0) > TAXONOMY_CONTEXT_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new HubContextResponseLimitError();
  }
  if (!response.body) return response;
  let size = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > TAXONOMY_CONTEXT_RESPONSE_BYTES) {
          controller.error(new HubContextResponseLimitError());
          return;
        }
        controller.enqueue(chunk);
      },
    })
  );
  const bounded = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperties(bounded, {
    url: { value: response.url },
    redirected: { value: response.redirected },
    type: { value: response.type },
  });
  return bounded;
};
