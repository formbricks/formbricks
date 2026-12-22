import { vi } from "vitest";

// Mock the BA instance + the SSO request-context wrapper so the route's delegation can be asserted
// without the real auth graph. The wrapper's own AsyncLocalStorage behavior is covered in
// sso-request-context's tests + the cutover integration check (runbook §4); here we assert the route
// runs `auth.handler` INSIDE `runWithSsoRequestContext` for both verbs.
//
// The observability context (`better-auth-request-context` + `better-auth-path-label`) is deliberately
// NOT mocked: what needs proving is that this route wires them correctly, and a mock of either would
// assert the test's own arrangement instead. `api` mirrors the shape route.ts reads the label
// vocabulary from — each endpoint function carries its declared path.
const { handlerMock, runWithCtxMock, authContextMock, retryCleanupMock, settleMock } = vi.hoisted(() => ({
  // Parameter declared even though the body ignores it: `mock.calls` is typed from the signature, so
  // without it `calls[0]` is a zero-length tuple and every `calls[0][0]` read below is a type error.
  handlerMock: vi.fn((_request: Request) => Promise.resolve(new Response("ok", { status: 200 }))),
  runWithCtxMock: vi.fn((fn: () => unknown) => fn()),
  // The two things the route reads off `auth.$context` to diagnose the OAuth state cookie (ENG-6692).
  authContextMock: vi.fn(() =>
    Promise.resolve({
      secret: "eng-6692-route-test-secret-0123456789abcdef",
      createAuthCookie: (name: string) => ({ name: `formbricks.${name}` }),
      authCookies: {
        sessionToken: { name: "formbricks.session_token", attributes: { path: "/", httpOnly: true } },
        sessionData: { name: "formbricks.session_data", attributes: { path: "/", httpOnly: true } },
        dontRememberToken: { name: "formbricks.dont_remember", attributes: { path: "/", httpOnly: true } },
      },
    })
  ),
  retryCleanupMock: vi.fn((_userId: string) => Promise.resolve(false)),
  settleMock: vi.fn((_user: { id: string }) => Promise.resolve<unknown>(undefined)),
}));

vi.mock("@/modules/auth/lib/auth", () => {
  const api = {
    getSession: { path: "/get-session" },
    signInEmail: { path: "/sign-in/email" },
    resetPassword: { path: "/reset-password" },
    deleteUser: { path: "/delete-user" },
    deleteUserCallback: { path: "/delete-user/callback" },
    resetPasswordCallback: { path: "/reset-password/:token" },
    // The OAuth callback Better Auth really declares (`api/routes/callback.mjs`). Present here so the
    // label vocabulary matches production: without it `callback` is not a known first segment and a
    // pinned SSO callback would label `unknown` in this suite while labelling correctly in the app.
    callbackOAuth: { path: "/callback/:id" },
    // A nullish entry, deliberately. The label vocabulary is built at MODULE LOAD from this object,
    // so `endpoint.path` on a null would throw there and take down every `/api/auth/*` request — the
    // route, not just the tag. Importing this file at all is what asserts it does not.
    nullishEndpoint: null,
  };
  return {
    auth: {
      handler: handlerMock,
      api,
      get $context() {
        return authContextMock();
      },
    },
    // The real accessor's shape, over this registry: the route builds its label vocabulary from it.
    getDeclaredAuthPaths: () =>
      Object.values(api).map((endpoint) => (endpoint as { path?: string } | null)?.path),
  };
});
vi.mock("@formbricks/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn(), withContext: vi.fn() },
}));
vi.mock("@/modules/account/lib/better-auth-account-deletion", () => ({
  settleAccountDeletionWithoutHook: settleMock,
}));
vi.mock("@/modules/auth/lib/session-revocation", () => ({
  retrySessionCacheCleanup: retryCleanupMock,
}));
vi.mock("@/modules/ee/sso/lib/sso-request-context", () => ({
  runWithSsoRequestContext: runWithCtxMock,
}));

export { authContextMock, handlerMock, retryCleanupMock, runWithCtxMock, settleMock };
