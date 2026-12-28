import { getStartInfo } from "@/bridge/host";
import { type THttpResponse, httpRequest } from "@/bridge/http";
import { startTimer } from "@/bridge/timers";
import { SDK_CORE_VERSION } from "@/bridge/version";
import { Logger } from "@/lib/common/logger";
import { type ApiSuccessResponse, type CreateOrUpdateUserResponse } from "@/types/api";
import { type TWorkspaceState, type TWorkspaceStateSurvey } from "@/types/config";
import { type TDebugFetchError } from "@/types/debug";
import { type ApiErrorResponse, type Result, err, ok } from "@/types/error";

const NETWORK_ERROR: ApiErrorResponse = {
  code: "network_error",
  status: 500,
  message: "Something went wrong",
};

/** Waits after a failed try before the next one: at most 2 more tries, each after a longer wait. */
const RETRY_WAITS_MS = [1_000, 3_000];

/** A `Retry-After` longer than this isn't waited out: the call fails instead of holding its command. */
const MAX_RETRY_AFTER_MS = 60_000;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    startTimer(resolve, ms);
  });

/**
 * How long a 429 or 5xx asks to wait, from its `Retry-After` (seconds or an HTTP date), or `undefined` when it
 * sent none that can be read.
 */
const readRetryAfterMs = (headers: Record<string, string>): number | undefined => {
  const value = headers["retry-after"]?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
};

/**
 * Whether a try is worth repeating (ENG-7620 #3), and after how long: network errors, timeouts, 5xx and
 * 429 are; other 4xx never are. `null` means don't try again. `requestWithRetries` asks this only for a 429
 * when the request carries user attributes (ENG-3728).
 */
const retryWaitMs = (response: THttpResponse, retry: number): number | null => {
  const backoff = RETRY_WAITS_MS[retry] as number | undefined;
  if (backoff === undefined) return null;
  if (!response.ok) return backoff;
  if (response.status < 500 && response.status !== 429) return null;
  const retryAfter = readRetryAfterMs(response.headers);
  if (retryAfter === undefined) return backoff;
  return retryAfter <= MAX_RETRY_AFTER_MS ? retryAfter : null;
};

/** One call through the shell, repeated while `retryWaitMs` says so. SDK Core owns this rule, not the shell. */
const requestWithRetries = async (
  request: Parameters<typeof httpRequest>[0],
  retryUnknownOutcome: boolean
): Promise<THttpResponse> => {
  for (let retry = 0; ; retry += 1) {
    const response = await httpRequest(request);
    // A lost response can leave an Identify write committed. A new request would resolve the
    // public user ID again and could apply the old attributes to its new contact.
    if (!retryUnknownOutcome && (!response.ok || response.status !== 429)) return response;
    const waitMs = retryWaitMs(response, retry);
    if (waitMs === null) return response;
    Logger.getInstance().debug(`Trying ${request.method} ${request.url} again in ${waitMs.toString()} ms`);
    await wait(waitMs);
  }
};

/**
 * No header that makes a browser send a CORS preflight on a GET: a server older than 6.3 fails that
 * preflight for `/targeting` (no route, so a 404). The browser then hides the 404 behind a network error,
 * and SDK Core could not fall back to `/environment` (ADR 0101). So `Content-Type` goes only on a request
 * with a body, and debug mode skips caches with a query parameter in place of `Cache-Control: no-cache`:
 * the browser and the CDN cache per full URL, and the server ignores parameters it doesn't read.
 */
const requestHeaders = (hasBody: boolean): Record<string, string> =>
  hasBody ? { "Content-Type": "application/json" } : {};

const withCacheBypass = (url: string, isDebug: boolean): string => {
  if (!isDebug) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}nocache=${Date.now().toString()}`;
};

/** The Targeting list's path (ADR 0101), without the `?sdk=&core=` query. */
export const targetingListPath = (workspaceId: string): string => `/api/v2/client/${workspaceId}/targeting`;

/**
 * One call to the Formbricks server, made by the shell (`http.request`), with SDK Core's retries. The
 * URL is built as a string: `URL` is not in the runtime baseline.
 */
export const makeRequest = async <T>(
  appUrl: string,
  endpoint: string,
  method: "GET" | "POST",
  data?: unknown,
  isDebug = false,
  { retryUnknownOutcome = true }: { retryUnknownOutcome?: boolean } = {}
): Promise<Result<T, ApiErrorResponse>> => {
  const url = appUrl + endpoint;
  const body = data ? JSON.stringify(data) : undefined;
  const response = await requestWithRetries(
    {
      method,
      url: method === "GET" ? withCacheBypass(url, isDebug) : url,
      headers: requestHeaders(body !== undefined),
      ...(body !== undefined && { body }),
    },
    retryUnknownOutcome
  );

  if (!response.ok) {
    return err({ ...NETWORK_ERROR, url });
  }

  let json: unknown;
  try {
    json = JSON.parse(response.body);
  } catch {
    return err({ ...NETWORK_ERROR, status: response.status, url });
  }

  if (response.status < 200 || response.status >= 300) {
    const errorResponse = (isObject(json) ? json : {}) as Partial<ApiErrorResponse>;
    return err({
      code: errorResponse.code === "forbidden" ? "forbidden" : "network_error",
      status: response.status,
      message:
        typeof errorResponse.message === "string" && errorResponse.message
          ? errorResponse.message
          : "Something went wrong",
      url,
      ...(Object.keys(errorResponse.details ?? {}).length > 0 && { details: errorResponse.details }),
    });
  }

  // A broken success (no `data`) counts as a failed fetch (ENG-7620 #7).
  if (!isObject(json) || !("data" in json)) {
    return err({ ...NETWORK_ERROR, status: response.status, url, message: "The server sent no data" });
  }

  return ok((json as unknown as ApiSuccessResponse<T>).data);
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class ApiClient {
  private readonly appUrl: string;
  private readonly workspaceId: string;
  private readonly isDebug: boolean;

  constructor({ appUrl, workspaceId, isDebug }: { appUrl: string; workspaceId: string; isDebug: boolean }) {
    this.appUrl = appUrl;
    this.workspaceId = workspaceId;
    this.isDebug = isDebug;
  }

  async createOrUpdateUser(userUpdateInput: {
    userId: string;
    attributes?: Record<string, string | number>;
  }): Promise<Result<CreateOrUpdateUserResponse, ApiErrorResponse>> {
    // Pass attributes as-is to preserve number types
    // The backend will use the JS type to determine the attribute data type
    return makeRequest(
      this.appUrl,
      `/api/v2/client/${this.workspaceId}/user`,
      "POST",
      {
        userId: userUpdateInput.userId,
        attributes: userUpdateInput.attributes,
      },
      this.isDebug,
      { retryUnknownOutcome: Object.keys(userUpdateInput.attributes ?? {}).length === 0 }
    );
  }

  /** The Targeting list (ADR 0101), with the same `?sdk=&core=` as the environment request. */
  async getTargetingList(): Promise<Result<TWorkspaceState, ApiErrorResponse>> {
    return makeRequest(
      this.appUrl,
      `${targetingListPath(this.workspaceId)}${this.sdkQuery()}`,
      "GET",
      undefined,
      this.isDebug
    );
  }

  /**
   * One survey in full, when it shows. One try, no retries: a survey whose fetch fails is skipped, and
   * waiting out retries would hold it long past its delay.
   */
  async getSurvey(surveyId: string): Promise<Result<TWorkspaceStateSurvey, TDebugFetchError>> {
    const response = await httpRequest({
      method: "GET",
      url: withCacheBypass(
        `${this.appUrl}/api/v2/client/${this.workspaceId}/surveys/${encodeURIComponent(surveyId)}`,
        this.isDebug
      ),
      headers: requestHeaders(false),
    });
    if (!response.ok) return err(response.error);
    if (response.status < 200 || response.status >= 300) return err(response.status);
    try {
      const json: unknown = JSON.parse(response.body);
      const survey = isObject(json) ? json.data : undefined;
      if (isObject(survey) && survey.id === surveyId) return ok(survey as unknown as TWorkspaceStateSurvey);
    } catch {
      // A body that isn't JSON is an invalid response, like one without the survey.
    }
    return err("invalidResponse");
  }

  private sdkQuery(): string {
    const platform = getStartInfo()?.platform ?? "web-shell";
    return `?sdk=${encodeURIComponent(platform)}&core=${encodeURIComponent(SDK_CORE_VERSION)}`;
  }

  /**
   * The environment request names the shell's platform and this SDK Core's version (ENG-7623 #16), for
   * diagnostics and the server's Old SDK rule. Not a public API.
   */
  async getWorkspaceState(): Promise<Result<TWorkspaceState, ApiErrorResponse>> {
    return makeRequest(
      this.appUrl,
      `/api/v1/client/${this.workspaceId}/environment${this.sdkQuery()}`,
      "GET",
      undefined,
      this.isDebug
    );
  }
}
