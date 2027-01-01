import "server-only";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import { loggableAIError, mapV3AIError } from "@/app/api/v3/lib/ai-errors";
import { getV3SessionUserId, requireSessionWorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  problemBadGateway,
  problemUnauthorized,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { RedactedAIError } from "@/lib/ai/loggable-error";
import { assertOrganizationAIConfigured, getOrganizationAIConfig } from "@/lib/ai/service";
import {
  AI_TRANSLATION_BATCH_TOO_LARGE,
  AI_TRANSLATION_OUTPUT_TOO_LONG,
  translateFields,
} from "@/modules/ee/ai-translation/lib/translate-fields";
import { getAITranslationLanguageName } from "@/modules/ee/ai-translation/lib/translation-languages";
import type { TAITranslationBody } from "../schemas";
import type { TAITranslationAvailabilityResource, TAITranslationResource } from "../serializers";

/**
 * AI translation for the Language tab of the survey and creative editors: whether it is available, and the
 * translation itself. Nothing is saved — the editor merges the texts into its draft — so neither call is
 * audited. The AI gates (plan, organization toggle, instance configuration) are checked after
 * authorization, so an unauthorized caller learns nothing about the organization.
 */

type TRequestContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
};

const operationLog = ({ requestId }: TRequestContext) => logger.withContext({ requestId });

/**
 * `GET /api/internal/ai-translations/availability?workspaceId=`: whether the workspace's organization may
 * use AI translation, and if not, why. Asks for the same access as the translation itself
 * (`workspace.write`), so the editor never offers what the POST would refuse.
 */
export async function getAITranslationAvailabilityOperation({
  workspaceId,
  ...context
}: TRequestContext & { workspaceId: string }): Promise<Response> {
  const { authentication, requestId, instance } = context;

  const access = await requireSessionWorkspaceAccess(
    authentication,
    workspaceId,
    "readWrite",
    requestId,
    instance
  );
  if (access instanceof Response) return access;

  try {
    const aiConfig = await getOrganizationAIConfig(access.organizationId);
    let availability: TAITranslationAvailabilityResource = { available: true };
    if (!aiConfig.isAISmartToolsEntitled) {
      availability = { available: false, reason: "not_in_plan" };
    } else if (!aiConfig.isAISmartToolsEnabled) {
      availability = { available: false, reason: "not_enabled" };
    } else if (!aiConfig.isInstanceConfigured) {
      availability = { available: false, reason: "instance_not_configured" };
    }

    return successResponse(availability, { requestId });
  } catch (error) {
    // An organization deleted between the check and the lookup reads as the same 403.
    return mapV3ThrownError(error, {
      log: operationLog(context),
      requestId,
      instance,
      operation: "aiTranslations.availability",
    });
  }
}

/**
 * `POST /api/internal/ai-translations?workspaceId=`: translate default-language texts of a survey or a
 * creative into another language. Needs `workspace.write` and AI smart tools for the organization.
 *
 * - AI not in the plan or switched off → 403, AI not configured on the instance → 503, each with the
 *   code the editor's message is chosen by; provider quota exhausted → 429
 * - more text than one answer can hold → 422 `ai_output_too_long`, so the editor can say to translate
 *   in parts rather than retry; more batches than one request may run → 422 `ai_translation_batch_too_large`
 * - some batches failed and others translated → 200 with what translated and the failure's `errorCode`
 * - any other provider failure → 502, logged without its message, which can carry the customer's text
 */
export async function translateFieldsOperation({
  workspaceId,
  body,
  ...context
}: TRequestContext & { workspaceId: string; body: TAITranslationBody }): Promise<Response> {
  const { authentication, requestId, instance } = context;

  const access = await requireSessionWorkspaceAccess(
    authentication,
    workspaceId,
    "readWrite",
    requestId,
    instance
  );
  if (access instanceof Response) return access;
  const userId = getV3SessionUserId(authentication);
  if (!userId) return problemUnauthorized(requestId, "Session required", instance);

  try {
    await assertOrganizationAIConfigured(access.organizationId);

    const outcome = await translateFields({
      organizationId: access.organizationId,
      workspaceId: access.workspaceId,
      userId,
      fields: body.fields,
      sourceLanguage: getAITranslationLanguageName(body.sourceLanguage),
      targetLanguage: getAITranslationLanguageName(body.targetLanguage),
    });

    const resource: TAITranslationResource = outcome;
    return successResponse(resource, { requestId });
  } catch (error) {
    return translateFailure(error, { ...context, ...access });
  }
}

const translateFailure = (
  error: unknown,
  {
    requestId,
    instance,
    workspaceId,
    organizationId,
  }: TRequestContext & { workspaceId: string; organizationId: string }
): Response => {
  const log = logger.withContext({ requestId, workspaceId });

  if (error instanceof InvalidInputError && error.message === AI_TRANSLATION_BATCH_TOO_LARGE) {
    return problemUnprocessableContent(requestId, "Too many texts to translate in one request.", {
      instance,
      code: AI_TRANSLATION_BATCH_TOO_LARGE,
    });
  }

  if (error instanceof InvalidInputError && error.message === AI_TRANSLATION_OUTPUT_TOO_LONG) {
    return problemUnprocessableContent(requestId, "There is too much text to translate at once.", {
      instance,
      code: "ai_output_too_long",
    });
  }

  const aiResponse = mapV3AIError(error, {
    requestId,
    instance,
    workspaceId,
    organizationId,
    operation: "aiTranslations.translate",
  });
  if (aiResponse) return aiResponse;

  if (error instanceof RedactedAIError) {
    // Name, frames and provider status only: the message can repeat the customer's text or the model's output.
    log.error({ ...loggableAIError(error) }, "Failed to translate fields");
    return problemBadGateway(
      requestId,
      "The AI provider could not translate these texts. Try again.",
      instance
    );
  }

  return mapV3ThrownError(error, { log, requestId, instance, operation: "aiTranslations.translate" });
};
