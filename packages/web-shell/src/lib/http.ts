import type { TToCore, TToShell } from "@formbricks/sdk-core/web";

type THttpRequest = Extract<TToShell, { type: "http.request" }>;
type THttpResponse = Extract<TToCore, { type: "http.response" }>;

/**
 * Makes one request SDK Core asked for and returns its answer. SDK Core owns the timeout and the retries
 * and ignores a late answer, so the shell only makes the call: header names lower-case, the body as raw
 * text, and any failure to get a response as a network error.
 */
export const sendHttpRequest = async (request: THttpRequest): Promise<THttpResponse> => {
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    return {
      type: "http.response",
      id: request.id,
      status: response.status,
      headers,
      body: await response.text(),
    };
  } catch {
    return { type: "http.response", id: request.id, error: "network" };
  }
};
