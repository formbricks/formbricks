import { TDisplayCreateInput } from "@formbricks/types/displays";
import { Result } from "@formbricks/types/error-handlers";
import { type ApiErrorResponse, FILE_UPLOAD_ERROR_NAMES } from "@formbricks/types/errors";
import { TSurveyQuotaAction } from "@formbricks/types/quota";
import { TClientResponseInput, TClientResponseUpdateInput } from "@formbricks/types/responses";
import {
  STORAGE_CONFIGURATION_ERROR_CODES,
  type TFileUploadRetryState,
  type TStorageApiErrorDetails,
  type TUploadFileAccess,
  type TUploadFileConfig,
  type TUploadFileResponse,
} from "@formbricks/types/storage";
import { makeRequest } from "@/lib/utils";

const getUploadRetryFields = (retry?: TFileUploadRetryState) =>
  retry ? { retryUpload: true, uploadToken: retry.token } : {};

/** Keep the write capability before storage can commit and lose its acknowledgement. */
const retainUploadRetryToken = (data: TUploadFileResponse["data"], retry?: TFileUploadRetryState): void => {
  if (!retry) return;
  if (typeof data.uploadToken !== "string" || !data.uploadToken)
    throw new Error("Upload retry capability missing");
  retry.token = data.uploadToken;
};

type TResponseCreateResponseQuotaFull = {
  quotaFull: true;
  quota: { id: string; action: TSurveyQuotaAction; endingCardId?: string };
};

type TResponseCreateResponseWithoutQuota = {
  quotaFull: false;
};

type TResponseQuota = TResponseCreateResponseQuotaFull | TResponseCreateResponseWithoutQuota;

type TResponseCreateResponse = {
  id: string;
} & TResponseQuota;

type TResponseUpdateResponse = Record<string, unknown> & TResponseQuota;

type TUploadApiErrorResponse = ApiErrorResponse & {
  details?: ApiErrorResponse["details"] & TStorageApiErrorDetails;
};

const parseUploadErrorResponse = async (response: Response): Promise<TUploadApiErrorResponse | undefined> => {
  try {
    return (await response.json()) as TUploadApiErrorResponse;
  } catch {
    return undefined;
  }
};

// Simple API client using fetch
export class ApiClient {
  readonly appUrl: string;
  readonly workspaceId: string;

  constructor({ appUrl, workspaceId }: { appUrl: string; workspaceId: string }) {
    this.appUrl = appUrl;
    this.workspaceId = workspaceId;
  }

  async createDisplay(
    displayInput: Omit<TDisplayCreateInput, "workspaceId"> & { contactId?: string }
  ): Promise<Result<{ id: string }, ApiErrorResponse>> {
    const fromV1 = !!displayInput.userId;

    return makeRequest(
      this.appUrl,
      `/api/${fromV1 ? "v1" : "v2"}/client/${this.workspaceId}/displays`,
      "POST",
      displayInput
    );
  }

  async getResponseIdByDisplayId(
    displayId: string
  ): Promise<Result<{ responseId: string | null }, ApiErrorResponse>> {
    return makeRequest(
      this.appUrl,
      `/api/v1/client/${this.workspaceId}/displays/${displayId}/response`,
      "GET"
    );
  }

  async createResponse(
    responseInput: Omit<TClientResponseInput, "workspaceId"> & {
      contactId: string | null;
      recaptchaToken?: string;
    }
  ): Promise<Result<TResponseCreateResponse, ApiErrorResponse>> {
    const fromV1 = !!responseInput.userId;

    return makeRequest(
      this.appUrl,
      `/api/${fromV1 ? "v1" : "v2"}/client/${this.workspaceId}/responses`,
      "POST",
      responseInput
    );
  }

  async updateResponse({
    responseId,
    finished,
    endingId,
    data,
    ttc,
    variables,
    language,
    pinAuthToken,
    inviteToken,
    markLowQuality,
    notShown,
    choiceIds,
  }: TClientResponseUpdateInput & { responseId: string }): Promise<
    Result<TResponseUpdateResponse, ApiErrorResponse>
  > {
    return makeRequest(this.appUrl, `/api/v1/client/${this.workspaceId}/responses/${responseId}`, "PUT", {
      finished,
      endingId,
      data,
      ttc,
      variables,
      language,
      pinAuthToken,
      inviteToken,
      markLowQuality,
      notShown,
      choiceIds,
    });
  }

  async uploadFile(
    file: {
      type: string;
      name: string;
      base64: string;
    },
    {
      allowedFileExtensions,
      optimizedPhoto,
      surveyId,
      elementId,
      pinAuthToken,
      inviteToken,
      singleUseId,
      url,
    }: (TUploadFileConfig & TUploadFileAccess) | undefined = {},
    signal?: AbortSignal,
    retry?: TFileUploadRetryState
  ): Promise<string> {
    if (!file.name || !file.type || !file.base64) {
      throw new Error(`Invalid file object`);
    }

    const payload = {
      ...getUploadRetryFields(retry),
      fileName: file.name,
      fileType: file.type,
      allowedFileExtensions,
      optimizedPhoto,
      surveyId,
      elementId,
      pinAuthToken,
      inviteToken,
      singleUseId,
      url,
    };

    const response = await fetch(`${this.appUrl}/api/v1/client/${this.workspaceId}/storage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok) {
      const json = await parseUploadErrorResponse(response);

      if (response.status === 400 && json?.details?.fileName) {
        const err = new Error("Invalid file name");
        err.name = FILE_UPLOAD_ERROR_NAMES.INVALID_FILE_NAME;
        throw err;
      }

      if (
        response.status >= 500 &&
        json?.details?.storage_error_code &&
        STORAGE_CONFIGURATION_ERROR_CODES.has(json.details.storage_error_code)
      ) {
        const err = new Error("File upload service is not configured");
        err.name = FILE_UPLOAD_ERROR_NAMES.STORAGE_NOT_CONFIGURED;
        throw err;
      }

      throw new Error(`Upload failed with status: ${String(response.status)}`);
    }

    const json = (await response.json()) as TUploadFileResponse;

    const { data } = json;
    retainUploadRetryToken(data, retry);

    const { signedUrl, fileUrl, presignedFields } = data as {
      signedUrl: string;
      presignedFields: Record<string, string>;
      fileUrl: string;
    };

    if (!signedUrl || !presignedFields || !fileUrl) {
      throw new Error("Invalid response");
    }

    const formData = new FormData();

    Object.entries(presignedFields).forEach(([key, value]) => {
      formData.append(key, value);
    });

    try {
      const binaryString = atob(file.base64.split(",")[1]);
      const uint8Array = Uint8Array.from(binaryString, (char) => char.charCodeAt(0));
      const blob = new Blob([uint8Array], { type: file.type });

      formData.append("file", blob);
    } catch (err) {
      console.error(err);
      throw new Error("Error uploading file", { cause: err });
    }

    let uploadResponse: Response;

    try {
      uploadResponse = await fetch(signedUrl, {
        method: "POST",
        body: formData,
        signal,
      });
    } catch (err) {
      console.error("Error uploading file", err);
      const error = new Error("File upload service is unavailable");
      error.name = FILE_UPLOAD_ERROR_NAMES.STORAGE_UPLOAD_FAILED;
      throw error;
    }

    if (!uploadResponse.ok) {
      const errorText = await uploadResponse.text();

      if (presignedFields && errorText.includes("EntityTooLarge")) {
        const error = new Error("File size exceeds the size limit for your plan");
        error.name = FILE_UPLOAD_ERROR_NAMES.FILE_TOO_LARGE;
        throw error;
      }

      const error = new Error(`Upload failed with status: ${String(uploadResponse.status)}`);
      error.name = FILE_UPLOAD_ERROR_NAMES.STORAGE_UPLOAD_FAILED;
      throw error;
    }

    return fileUrl;
  }
}
