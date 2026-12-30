import { vi } from "vitest";
import { TIntegrationGoogleSheets } from "@formbricks/types/integration/google-sheet";

vi.mock("@/lib/integration/service", () => ({ createOrUpdateIntegration: vi.fn() }));

/**
 * An in-memory stand-in for the Redis locks `writeData` takes per spreadsheet. A lock with an entry in
 * `lockExpiresAt` lapses at that `Date.now()`; one set without it (another writer's, in a test) never does.
 */
const lockStore = vi.hoisted(() => new Map<string, string>());
const lockExpiresAt = vi.hoisted(() => new Map<string, number>());
/** While true, every lease renewal fails as if Redis were unreachable. */
const renewalsFail = vi.hoisted(() => ({ current: false }));
const cacheMock = vi.hoisted(() => {
  const liveLock = (key: string) => {
    const expiresAt = lockExpiresAt.get(key);
    if (expiresAt !== undefined && Date.now() >= expiresAt) {
      lockStore.delete(key);
      lockExpiresAt.delete(key);
    }
    return lockStore.get(key);
  };
  return {
    tryLock: vi.fn(
      (
        key: string,
        value: string,
        ttlMs: number
      ): Promise<{ ok: true; data: boolean } | { ok: false; error: { code: string } }> => {
        if (liveLock(key) !== undefined) return Promise.resolve({ ok: true, data: false });
        lockStore.set(key, value);
        lockExpiresAt.set(key, Date.now() + ttlMs);
        return Promise.resolve({ ok: true, data: true });
      }
    ),
    runRedisOperation: vi.fn(async (operation: (redis: unknown) => Promise<unknown>) =>
      operation({
        // The two token-checked scripts the service runs: PEXPIRE renews the lease, otherwise DEL releases it.
        eval: (script: string, options: { keys: string[]; arguments: string[] }) => {
          const [key] = options.keys;
          const renewing = script.includes("PEXPIRE");
          if (renewing && renewalsFail.current) return Promise.reject(new Error("Connection is closed."));
          if (liveLock(key) !== options.arguments[0]) return Promise.resolve(0);
          if (renewing) {
            lockExpiresAt.set(key, Date.now() + Number(options.arguments[1]));
            return Promise.resolve(1);
          }
          lockStore.delete(key);
          lockExpiresAt.delete(key);
          return Promise.resolve(1);
        },
      })
    ),
  };
});
vi.mock("@/lib/cache", () => ({ cache: cacheMock }));

vi.mock("@/lib/constants", () => ({
  GOOGLE_SHEETS_CLIENT_ID: "client-id",
  GOOGLE_SHEETS_CLIENT_SECRET: "client-secret",
  GOOGLE_SHEETS_REDIRECT_URL: "https://example.com/callback",
  GOOGLE_SHEET_MESSAGE_LIMIT: 50000,
}));

const sheetsMock = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  append: vi.fn(),
}));

const spreadsheetsGetMock = vi.hoisted(() => vi.fn());
const googleClientOptions = vi.hoisted(() => ({ oAuth2: vi.fn(), request: vi.fn() }));
const refreshAccessTokenMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ credentials: { access_token: "refreshed-token", expiry_date: 0 } })
);

type TSheetsCallback = (err: Error | null, res?: { data?: unknown } | null) => void;
type TSheetsMock = (params: Record<string, unknown>, callback: TSheetsCallback) => void;

/**
 * The real `sheets-client` runs on top of this: each authorized request is routed by its URL and method
 * to the mock for that Sheets method, called with the parameters googleapis took. A test then sees the
 * spreadsheet, the decoded range and the body the client sent.
 */
const routeSheetsRequest = vi.hoisted(
  () =>
    (
      opts: { url: string; method: string; params?: Record<string, unknown>; data?: unknown },
      mocks: { get: TSheetsMock; update: TSheetsMock; append: TSheetsMock; spreadsheetsGet: TSheetsMock }
    ): Promise<{ data: unknown }> => {
      const match = /^\/v4\/spreadsheets\/([^/]+)(?:\/values\/([^/:]+)(:append)?)?$/.exec(
        new URL(opts.url).pathname
      );
      if (!match) throw new Error(`Unexpected Google request: ${opts.method} ${opts.url}`);
      const [, spreadsheetId, range, append] = match;
      const params: Record<string, unknown> = {
        spreadsheetId: decodeURIComponent(spreadsheetId),
        ...opts.params,
      };
      if (range !== undefined) params.range = decodeURIComponent(range);
      if (opts.data !== undefined) params.requestBody = opts.data;

      let mock: TSheetsMock;
      if (range === undefined) mock = mocks.spreadsheetsGet;
      else if (append) mock = mocks.append;
      else mock = opts.method === "PUT" ? mocks.update : mocks.get;

      return new Promise((resolve, reject) => {
        mock(params, (err, res) => {
          if (err) reject(err);
          else resolve({ data: res?.data ?? {} });
        });
      });
    }
);

vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    constructor(options: unknown) {
      googleClientOptions.oAuth2(options);
    }
    setCredentials() {}
    refreshAccessToken = refreshAccessTokenMock;
    request(opts: { url: string; method: string; params?: Record<string, unknown>; data?: unknown }) {
      googleClientOptions.request(opts);
      return routeSheetsRequest(opts, {
        get: sheetsMock.get,
        update: sheetsMock.update,
        append: sheetsMock.append,
        spreadsheetsGet: spreadsheetsGetMock,
      });
    }
  },
}));

export const { alignRowToHeaders, getSpreadsheetNameById, GOOGLE_REQUEST_TIMEOUT_MS, writeData } =
  await import("@/lib/googleSheet/service");

/** An integration whose stored access token is still valid, so `authorize` never has to refresh. */
export const authorizedIntegration = {
  id: "integration1",
  type: "googleSheets",
  workspaceId: "ws1",
  config: {
    email: "owner@example.com",
    data: [],
    key: {
      scope: "https://www.googleapis.com/auth/spreadsheets",
      token_type: "Bearer",
      expiry_date: Date.now() + 60 * 60 * 1000,
      access_token: "access-token",
      refresh_token: "refresh-token",
    },
  },
} as TIntegrationGoogleSheets;
/**
 * Google never answers on the same tick: every mock here defers like a real request does, so a write
 * that fails is seen failing after `writeData` has moved on, as it would be in production (ENG-2250).
 */
export const respondAsync =
  (err: Error | null, onCall?: () => void) => (_params: unknown, callback: (err: Error | null) => void) => {
    setTimeout(() => {
      onCall?.();
      callback(err);
    }, 0);
  };

/** An empty sheet: the header row read returns no values. */
export const emptyHeaderRow = (
  _params: unknown,
  callback: (err: Error | null, res?: { data: { values?: string[][] } }) => void
) => {
  setTimeout(() => callback(null, { data: {} }), 0);
};

/**
 * ENG-4050: a minimal model of the Sheets API. `update` writes cells at the range's top-left cell;
 * `append` follows Google's documented rule — find the table at the range and write below its last
 * row — and, like Google, writes AT the range when no cell there holds a value. Driven through
 * `writeData`, it shows whether consecutive responses survive as separate rows.
 */
export const createFakeSheet = () => {
  const rows: string[][] = [];
  const parseRange = (range: string) => {
    const [, startColumn, startRow, endColumn = startColumn] =
      /^([A-Z]+)(\d+)(?::([A-Z]+)\d+)?$/.exec(range) ?? [];
    const toIndex = (letters: string) =>
      Array.from(letters).reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    return { row: Number(startRow) - 1, firstColumn: toIndex(startColumn), lastColumn: toIndex(endColumn) };
  };
  const rowHasValue = (row: number, from = 0, to = Infinity) =>
    (rows[row] ?? []).some((cell, column) => column >= from && column <= to && cell !== "");
  const writeRow = (row: number, values: string[]) => {
    rows[row] = values;
  };

  sheetsMock.get.mockImplementation(
    (_params: unknown, callback: (err: null, res: { data: { values?: string[][] } }) => void) => {
      const header = rows[0];
      setTimeout(() => callback(null, { data: header ? { values: [[...header]] } : {} }), 0);
    }
  );
  sheetsMock.update.mockImplementation(
    (params: { range: string; requestBody: { values: string[][] } }, callback: (err: null) => void) => {
      writeRow(parseRange(params.range).row, params.requestBody.values[0]);
      setTimeout(() => callback(null), 0);
    }
  );
  sheetsMock.append.mockImplementation(
    (params: { range: string; requestBody: { values: string[][] } }, callback: (err: null) => void) => {
      const { row, firstColumn, lastColumn } = parseRange(params.range);
      let target = row;
      if (rowHasValue(row, firstColumn, lastColumn)) {
        while (rowHasValue(target)) target++;
      }
      writeRow(target, params.requestBody.values[0]);
      setTimeout(() => callback(null), 0);
    }
  );

  return rows;
};

export const resetServiceMocks = () => {
  lockStore.clear();
  lockExpiresAt.clear();
  renewalsFail.current = false;
  googleClientOptions.request.mockClear();
  cacheMock.tryLock.mockClear();
  cacheMock.runRedisOperation.mockClear();
  sheetsMock.get.mockReset();
  sheetsMock.update.mockReset();
  sheetsMock.append.mockReset();
  sheetsMock.get.mockImplementation(emptyHeaderRow);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
};

export {
  cacheMock,
  lockExpiresAt,
  lockStore,
  renewalsFail,
  googleClientOptions,
  refreshAccessTokenMock,
  sheetsMock,
  spreadsheetsGetMock,
};
