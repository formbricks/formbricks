import { vi } from "vitest";
import { type OAuthClientCredentialsConfig } from "../oauth-token";

export const TOKEN_URL = "https://idp.example.internal/oauth/token";

export const baseConfig: OAuthClientCredentialsConfig = {
  tokenUrl: TOKEN_URL,
  clientId: "test-client",
  clientSecret: "test-secret",
  authStyle: "basic",
};

export const tokenResponse = (
  accessToken: string,
  extra: Record<string, unknown> = { expires_in: 600 }
): Response =>
  new Response(JSON.stringify({ access_token: accessToken, token_type: "Bearer", ...extra }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

// A token endpoint that mints tok-1, tok-2, … on each call.
export const createMintingFetch = (extra?: Record<string, unknown>) => {
  let counter = 0;
  return vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => {
    counter += 1;
    return Promise.resolve(tokenResponse(`tok-${counter}`, extra));
  });
};

export const getInit = (fetchMock: ReturnType<typeof vi.fn>, call = 0): RequestInit =>
  fetchMock.mock.calls[call][1] as RequestInit;
