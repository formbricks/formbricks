import { TDisplayCreateInput } from "@formbricks/types/displays";
import { FILE_UPLOAD_ERROR_NAMES } from "@formbricks/types/error-codes";
import { Result } from "@formbricks/types/error-handlers";
import type { ApiErrorResponse } from "@formbricks/types/errors";
import { TSurveyQuotaAction } from "@formbricks/types/quota";
import { TClientResponseInput, TClientResponseUpdateInput } from "@formbricks/types/responses";
import type { TUploadFileAccess, TUploadFileConfig, TUploadFileResponse } from "@formbricks/types/storage";
import {
  STORAGE_CONFIGURATION_ERROR_CODES,
  type TStorageApiErrorDetails,
} from "@formbricks/types/storage-error-codes";
import { makeRequest } from "@/lib/utils";
import { type SurveyApiError, retryRateLimited } from "./survey-rate-limit";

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
  /** Only when the create asked for one and the server gives one; see `requestContinueKey`. */
  continueKey?: string;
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

    const endpoint = `/api/${fromV1 ? "v1" : "v2"}/client/${this.workspaceId}/displays`;
    return retryRateLimited(() => makeRequest<{ id: string }>(this.appUrl, endpoint, "POST", displayInput));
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
  ): Promise<Result<TResponseCreateResponse, SurveyApiError>> {
    const fromV1 = !!responseInput.userId;

    return makeRequest(
      this.appUrl,
      `/api/${fromV1 ? "v1" : "v2"}/client/${this.workspaceId}/responses`,
      "POST",
      responseInput
    );
  }

  /** Restart in a mobile app (ADR 0123): nobody gets the response's answers back with this key any more. */
  async endContinueKey(input: {
    surveyId: string;
    key: string;
  }): Promise<Result<Record<string, never>, ApiErrorResponse>> {
    return makeRequest(this.appUrl, `/api/v2/client/${this.workspaceId}/survey-restarts`, "POST", input);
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
    distributionId,
    markLowQuality,
    notShown,
    choiceIds,
    linkAnswers,
  }: TClientResponseUpdateInput & { responseId: string }): Promise<
    Result<TResponseUpdateResponse, SurveyApiError>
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
      distributionId,
      markLowQuality,
      notShown,
      choiceIds,
      linkAnswers,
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
      surveyId,
      elementId,
      pinAuthToken,
      inviteToken,
      distributionId,
      singleUseId,
      url,
    }: (TUploadFileConfig & TUploadFileAccess) | undefined = {}
  ): Promise<string> {
    if (!file.name || !file.type || !file.base64) {
      throw new Error(`Invalid file object`);
    }

    const payload = {
      fileName: file.name,
      fileType: file.type,
      allowedFileExtensions,
      surveyId,
      elementId,
      pinAuthToken,
      inviteToken,
      distributionId,
      singleUseId,
      url,
    };

    const response = await fetch(`${this.appUrl}/api/v1/client/${this.workspaceId}/storage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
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
