import { httpRequest } from "@/bridge/http";
import { type ApiResponse, type ApiSuccessResponse, type CreateOrUpdateUserResponse } from "@/types/api";
import { type TWorkspaceState } from "@/types/config";
import { type ApiErrorResponse, type Result, err, ok } from "@/types/error";

const NETWORK_ERROR: ApiErrorResponse = {
  code: "network_error",
  status: 500,
  message: "Something went wrong",
};

/**
 * One call to the Formbricks server, made by the shell (`http.request`). The URL is built as a string:
 * `URL` is not in the runtime baseline.
 */
export const makeRequest = async <T>(
  appUrl: string,
  endpoint: string,
  method: "GET" | "POST",
  data?: unknown,
  isDebug = false
): Promise<Result<T, ApiErrorResponse>> => {
  const url = appUrl + endpoint;
  const body = data ? JSON.stringify(data) : undefined;
  const response = await httpRequest({
    method,
    url,
    headers: {
      "Content-Type": "application/json",
      ...(isDebug && { "Cache-Control": "no-cache" }),
    },
    ...(body !== undefined && { body }),
  });

  if (!response.ok) {
    return err(NETWORK_ERROR);
  }

  let json: ApiResponse;
  try {
    json = JSON.parse(response.body) as ApiResponse;
  } catch {
    return err({ ...NETWORK_ERROR, status: response.status, url });
  }

  if (response.status < 200 || response.status >= 300) {
    const errorResponse = json as ApiErrorResponse;
    return err({
      code: errorResponse.code === "forbidden" ? "forbidden" : "network_error",
      status: response.status,
      message: errorResponse.message || "Something went wrong",
      url,
      ...(Object.keys(errorResponse.details ?? {}).length > 0 && { details: errorResponse.details }),
    });
  }

  const successResponse = json as ApiSuccessResponse<T>;
  return ok(successResponse.data);
};

export class ApiClient {
  private appUrl: string;
  private workspaceId: string;
  private isDebug: boolean;

  constructor({
    appUrl,
    workspaceId,
    isDebug = false,
  }: {
    appUrl: string;
    workspaceId: string;
    isDebug: boolean;
  }) {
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
      this.isDebug
    );
  }

  async getWorkspaceState(): Promise<Result<TWorkspaceState, ApiErrorResponse>> {
    return makeRequest(
      this.appUrl,
      `/api/v1/client/${this.workspaceId}/environment`,
      "GET",
      undefined,
      this.isDebug
    );
  }
}
