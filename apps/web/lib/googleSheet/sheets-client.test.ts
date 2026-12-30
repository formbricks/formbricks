import { OAuth2Client } from "google-auth-library";
import { describe, expect, test, vi } from "vitest";
import { createSheetsClient, getGoogleAccountEmail } from "./sheets-client";

vi.mock("server-only", () => ({}));

type TRecordedRequest = { url: URL; method: string; body: unknown; authorization: string | null };

/**
 * A real google-auth-library client whose transport is a fake `fetch`: everything above the socket runs
 * as in production (URL building, query, JSON body, bearer header, gaxios retries and error messages).
 */
const clientAnswering = (...answers: Array<() => Response>) => {
  const requests: TRecordedRequest[] = [];
  const fetchImplementation = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({
      url: new URL(input instanceof Request ? input.url : input.toString()),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      authorization: headers.get("authorization"),
    });
    const answer = answers[Math.min(requests.length, answers.length) - 1];
    return Promise.resolve(answer());
  });
  const auth = new OAuth2Client({ transporterOptions: { fetchImplementation } });
  auth.setCredentials({ access_token: "token-1", expiry_date: Date.now() + 60 * 60 * 1000 });
  return { sheets: createSheetsClient(auth, 5_000), auth, requests };
};

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Google's AIP-193 error body. */
const googleError = (status: number, message: string) =>
  json({ error: { code: status, message, status: "FAILED_PRECONDITION" } }, status);

describe("createSheetsClient", () => {
  test("reads a range, with the range encoded into the path and the bearer token sent", async () => {
    const { sheets, requests } = clientAnswering(json({ values: [["Q1", "Q2"]] }));

    await expect(sheets.getValues("sheet/1", "1:1")).resolves.toEqual([["Q1", "Q2"]]);

    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("GET");
    expect(requests[0].url.href).toBe("https://sheets.googleapis.com/v4/spreadsheets/sheet%2F1/values/1%3A1");
    expect(requests[0].authorization).toBe("Bearer token-1");
  });

  test("reads an empty sheet as no rows", async () => {
    const { sheets } = clientAnswering(json({ range: "Sheet1!1:1" }));
    await expect(sheets.getValues("s", "1:1")).resolves.toEqual([]);
  });

  test("updates a range with PUT, RAW values and a JSON body", async () => {
    const { sheets, requests } = clientAnswering(json({}));

    await sheets.updateValues("s", "A1", [["a", "b"]]);

    expect(requests[0].method).toBe("PUT");
    expect(requests[0].url.pathname).toBe("/v4/spreadsheets/s/values/A1");
    expect(requests[0].url.searchParams.get("valueInputOption")).toBe("RAW");
    expect(requests[0].body).toEqual({ values: [["a", "b"]] });
  });

  test("appends below the table with POST to the range's :append", async () => {
    const { sheets, requests } = clientAnswering(json({}));

    await sheets.appendValues("s", "A1:C1", [["1", "2", "3"]]);

    expect(requests[0].method).toBe("POST");
    expect(requests[0].url.pathname).toBe("/v4/spreadsheets/s/values/A1%3AC1:append");
    expect(requests[0].url.searchParams.get("valueInputOption")).toBe("RAW");
    expect(requests[0].body).toEqual({ values: [["1", "2", "3"]] });
  });

  test("asks for the title field only", async () => {
    const { sheets, requests } = clientAnswering(json({ properties: { title: "Responses" } }));

    await expect(sheets.getSpreadsheetTitle("s")).resolves.toBe("Responses");
    expect(requests[0].url.pathname).toBe("/v4/spreadsheets/s");
    expect(requests[0].url.searchParams.get("fields")).toBe("properties.title");
  });

  test("rejects with Google's message and status", async () => {
    const { sheets } = clientAnswering(googleError(403, "The caller does not have permission"));

    await expect(sheets.getSpreadsheetTitle("s")).rejects.toMatchObject({
      message: "The caller does not have permission",
      status: 403,
    });
  });

  test("retries a read Google could not answer, as googleapis did", async () => {
    const { sheets, requests } = clientAnswering(
      googleError(503, "Backend Error"),
      json({ values: [["Q1"]] })
    );

    await expect(sheets.getValues("s", "1:1")).resolves.toEqual([["Q1"]]);
    expect(requests).toHaveLength(2);
  });

  test("sends an append once, even when Google fails it", async () => {
    // A POST is not idempotent: a retry after a 503 that was applied would write the response twice.
    const { sheets, requests } = clientAnswering(googleError(503, "Backend Error"), json({}));

    await expect(sheets.appendValues("s", "A1:A1", [["x"]])).rejects.toMatchObject({ status: 503 });
    expect(requests).toHaveLength(1);
  });
});

describe("getGoogleAccountEmail", () => {
  test("reads the email of the account the token acts for", async () => {
    const { auth, requests } = clientAnswering(json({ email: "owner@example.com", id: "1" }));

    await expect(getGoogleAccountEmail(auth, 5_000)).resolves.toBe("owner@example.com");
    expect(requests[0].url.href).toBe("https://www.googleapis.com/oauth2/v2/userinfo");
    expect(requests[0].authorization).toBe("Bearer token-1");
  });

  test("is undefined when Google sends no email", async () => {
    const { auth } = clientAnswering(json({ id: "1" }));
    await expect(getGoogleAccountEmail(auth, 5_000)).resolves.toBeUndefined();
  });
});
