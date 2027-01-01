// @vitest-environment node
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, test, vi } from "vitest";
import { runWithRequestScope } from "@/lib/request-scope";
import { createCookieJar } from "@/server/cookie-jar";
import { requestScopeCookies } from "./request-scope-cookies";

// No framework: outside a request scope the host has no request to read, as in the API server.
vi.mock("@/lib/request-scope/host", () => ({
  readHostRequestHeaders: () =>
    Promise.reject(new Error("getRequestHeaders was called outside a request scope")),
  readHostRequestCookies: () =>
    Promise.reject(new Error("getRequestCookies was called outside a request scope")),
  scheduleAfterHostResponse: () => undefined,
  revalidateHostPage: () => undefined,
}));

const createAuth = (session?: { updateAge: number }) =>
  betterAuth({
    session,
    baseURL: "http://localhost:3000",
    secret: "request-scope-cookies-test-secret-0123456789",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
    plugins: [requestScopeCookies()],
  });

const credentials = { email: "ada@example.com", password: "correct-horse-battery-1A", name: "Ada" };

describe("requestScopeCookies", () => {
  test("a sign-in made in code writes its session cookie to the request's cookies", async () => {
    const auth = createAuth();
    const cookies = createCookieJar(null);

    await runWithRequestScope({ headers: new Headers(), cookies }, () =>
      auth.api.signUpEmail({ body: credentials })
    );

    const session = cookies.getAll().find((cookie) => cookie.name.endsWith("session_token"));
    expect(session?.value).toBeTruthy();

    const responseHeaders = new Headers();
    cookies.applyTo(responseHeaders);
    const sessionCookie = responseHeaders.getSetCookie().find((cookie) => cookie.includes("session_token="));
    // Every attribute Better Auth asked for must survive the trip through the request's cookies.
    expect(sessionCookie).toMatch(/session_token=[^;]+/);
    expect(sessionCookie).toMatch(/; Path=\//);
    expect(sessionCookie).toMatch(/; Max-Age=\d+/);
    expect(sessionCookie).toMatch(/; HttpOnly/);
    expect(sessionCookie).toMatch(/; SameSite=lax/i);
  });

  test("a call through the HTTP handler sets cookies on its own response only", async () => {
    const auth = createAuth();
    const cookies = createCookieJar(null);
    const request = new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify(credentials),
    });

    const response = await runWithRequestScope({ headers: request.headers, cookies }, () =>
      auth.handler(request)
    );

    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().join("\n")).toContain("session_token=");
    expect(cookies.getAll()).toEqual([]);
  });

  test("a call with no request to answer (a job) succeeds and writes nothing", async () => {
    const auth = createAuth();

    const result = await auth.api.signUpEmail({ body: credentials });

    expect(result.user.email).toBe(credentials.email);
  });

  test("a session read during a Server Component render does not refresh the session", async () => {
    // Every read is due a refresh, so a read that writes nothing has skipped it.
    const auth = createAuth({ updateAge: 0 });
    const signUp = await auth.api.signUpEmail({ body: credentials, returnHeaders: true });
    const cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const readSession = async (requestHeaders: Record<string, string>) => {
      const cookies = createCookieJar(cookie);
      const session = await runWithRequestScope(
        { headers: new Headers({ ...requestHeaders, cookie }), cookies },
        () => auth.api.getSession({ headers: new Headers({ cookie }) })
      );
      const responseHeaders = new Headers();
      cookies.applyTo(responseHeaders);
      return { email: session?.user.email, written: responseHeaders.getSetCookie().length };
    };

    expect(await readSession({})).toEqual({
      email: credentials.email,
      written: expect.toSatisfy((n: number) => n > 0),
    });
    expect(await readSession({ RSC: "1", "next-action": "abc" })).toMatchObject({
      written: expect.toSatisfy((n: number) => n > 0),
    });
    expect(await readSession({ RSC: "1" })).toEqual({ email: credentials.email, written: 0 });
  });
});
