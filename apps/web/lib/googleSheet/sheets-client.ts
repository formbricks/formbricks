import "server-only";
import type { OAuth2Client } from "google-auth-library";

/**
 * The few Google calls the Sheets integration makes, over google-auth-library's authorized `request`.
 * The `googleapis` package wraps that same `request` for every Google API; we call five endpoints.
 *
 * `retry: true` keeps what googleapis turned on for every call: gaxios retries a GET or a PUT that got no
 * answer, a 408, a 429 or a 5xx, and never a POST, so an append is sent once. Errors are the same
 * `GaxiosError`s googleapis passed on, with Google's message and the HTTP `status`.
 */

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

type TValueRange = { values?: unknown[][] | null };

const spreadsheetUrl = (spreadsheetId: string): string =>
  `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}`;

const valuesUrl = (spreadsheetId: string, range: string): string =>
  `${spreadsheetUrl(spreadsheetId)}/values/${encodeURIComponent(range)}`;

export type TSheetsClient = ReturnType<typeof createSheetsClient>;

/** `timeout` bounds each attempt, in ms. */
export const createSheetsClient = (auth: OAuth2Client, timeout: number) => ({
  /** The cells of `range`, row by row. */
  getValues: async (spreadsheetId: string, range: string): Promise<unknown[][]> => {
    const { data } = await auth.request<TValueRange>({
      url: valuesUrl(spreadsheetId, range),
      method: "GET",
      timeout,
      retry: true,
    });
    return data.values ?? [];
  },

  /** Writes `values` into `range` as typed (`RAW`), replacing what is there. */
  updateValues: async (spreadsheetId: string, range: string, values: string[][]): Promise<void> => {
    await auth.request({
      url: valuesUrl(spreadsheetId, range),
      method: "PUT",
      params: { valueInputOption: "RAW" },
      data: { values },
      timeout,
      retry: true,
    });
  },

  /** Appends `values` below the table found at `range`, as typed (`RAW`). */
  appendValues: async (spreadsheetId: string, range: string, values: string[][]): Promise<void> => {
    await auth.request({
      url: `${valuesUrl(spreadsheetId, range)}:append`,
      method: "POST",
      params: { valueInputOption: "RAW" },
      data: { values },
      timeout,
      retry: true,
    });
  },

  /** The spreadsheet's title, or `undefined` when Google sends none. Asks for the title field only. */
  getSpreadsheetTitle: async (spreadsheetId: string): Promise<string | undefined> => {
    const { data } = await auth.request<{ properties?: { title?: string | null } | null }>({
      url: spreadsheetUrl(spreadsheetId),
      method: "GET",
      params: { fields: "properties.title" },
      timeout,
      retry: true,
    });
    return data.properties?.title ?? undefined;
  },
});

/** The email address of the Google account `auth` acts for, from the userinfo endpoint. */
export const getGoogleAccountEmail = async (
  auth: OAuth2Client,
  timeout: number
): Promise<string | undefined> => {
  const { data } = await auth.request<{ email?: string | null }>({
    url: USERINFO_URL,
    method: "GET",
    timeout,
    retry: true,
  });
  return data.email ?? undefined;
};
