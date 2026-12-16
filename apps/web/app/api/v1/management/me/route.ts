import { headers } from "next/headers";
import { NextRequest } from "next/server";
import { prisma } from "@formbricks/database";
import { loggableError } from "@formbricks/logger/loggable-error";
import { getSessionUser } from "@/app/api/v1/management/me/lib/utils";
import {
  getRateLimitErrorResponse,
  isRequestRateLimitedByEnvoy,
  isTooManyRequestsError,
} from "@/app/lib/api/client-rate-limit";
import { responses } from "@/app/lib/api/response";
import { hashSha256, isApiKeyLookupHashMatch, parseApiKeyV2 } from "@/lib/crypto";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";

const ALLOWED_PERMISSIONS = ["manage", "read", "write"] as const;

const apiKeySelect = {
  id: true,
  organizationId: true,
  lastUsedAt: true,
  apiKeyWorkspaces: {
    select: {
      workspace: {
        select: {
          id: true,
          organizationId: true,
          legacyEnvironmentId: true,
          createdAt: true,
          updatedAt: true,
          name: true,
          appSetupCompleted: true,
        },
      },
      permission: true,
    },
  },
  lookupHash: true,
};

type ApiKeyData = {
  id: string;
  lookupHash: string | null;
  organizationId: string;
  lastUsedAt: Date | null;
  apiKeyWorkspaces: Array<{
    permission: string;
    workspace: {
      id: string;
      organizationId: string;
      legacyEnvironmentId: string | null;
      createdAt: Date;
      updatedAt: Date;
      name: string;
      appSetupCompleted: boolean;
    };
  }>;
};

const validateApiKey = async (apiKey: string): Promise<ApiKeyData | null> => {
  const v2Parsed = parseApiKeyV2(apiKey);

  const apiKeyData = v2Parsed ? await validateV2ApiKey(v2Parsed) : await validateLegacyApiKey(apiKey);
  if (!apiKeyData) {
    return null;
  }

  // ENG-1749: drop workspace permissions outside the key's organization (defense-in-depth,
  // mirroring authenticateApiKeyFromHeaders) so a pre-fix cross-org row can't leak workspace
  // metadata through this legacy route.
  return {
    ...apiKeyData,
    apiKeyWorkspaces: apiKeyData.apiKeyWorkspaces.filter(
      (workspacePermission) => workspacePermission.workspace.organizationId === apiKeyData.organizationId
    ),
  };
};

const validateV2ApiKey = async (v2Parsed: { secret: string }): Promise<ApiKeyData | null> => {
  // Step 1: Fast SHA-256 lookup by indexed lookupHash
  const lookupHash = hashSha256(v2Parsed.secret);

  const apiKeyData = await prisma.apiKey.findUnique({
    where: { lookupHash },
    select: apiKeySelect,
  });

  // Step 2: a row found by SHA-256(secret) already proves possession of the 32-byte random secret
  // (see getApiKeyWithPermissions); no bcrypt, so random keys cannot burn CPU. Constant-time check
  // as defense-in-depth.
  if (!apiKeyData || !isApiKeyLookupHashMatch(apiKeyData.lookupHash, lookupHash)) return null;

  return apiKeyData;
};

const validateLegacyApiKey = async (apiKey: string): Promise<ApiKeyData | null> => {
  const hashedKey = hashSha256(apiKey);
  const result = await prisma.apiKey.findFirst({
    where: { hashedKey },
    select: apiKeySelect,
  });
  return result;
};

const checkRateLimit = async (userId: string) => {
  try {
    await applyRateLimit(rateLimitConfigs.api.v1, userId);
  } catch (error) {
    return responses.tooManyRequestsResponse(
      error instanceof Error ? error.message : "Unknown error occurred"
    );
  }
  return null;
};

const checkApiKeyRateLimit = async (request: NextRequest, apiKeyId: string): Promise<Response | null> => {
  // Next.js also uses this handler for HEAD. Only GET requests use the v1 API-key budget here.
  if (request.method !== "GET" || isRequestRateLimitedByEnvoy(request, "apiKey")) return null;

  try {
    await applyRateLimit(rateLimitConfigs.api.v1, apiKeyId);
  } catch (error) {
    return getRateLimitErrorResponse({
      request,
      error: isTooManyRequestsError(error) ? error : loggableError(error),
      cors: false,
    });
  }
  return null;
};

const updateApiKeyUsage = async (apiKeyId: string) => {
  await prisma.apiKey.update({
    where: { id: apiKeyId },
    data: { lastUsedAt: new Date() },
  });
};

const buildWorkspaceResponse = (apiKeyData: ApiKeyData) => {
  const workspace = apiKeyData.apiKeyWorkspaces[0].workspace;
  return Response.json({
    // Keep v1 payload shape stable while sourcing data from workspace.
    id: workspace.legacyEnvironmentId ?? workspace.id,
    type: "production",
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
    appSetupCompleted: workspace.appSetupCompleted,
    workspace: {
      id: workspace.id,
      name: workspace.name,
    },
    // Backwards compat: old consumers expect project fields
    project: {
      id: workspace.id,
      name: workspace.name,
    },
  });
};

const isValidApiKeyEnvironment = (apiKeyData: ApiKeyData): boolean => {
  return (
    apiKeyData.apiKeyWorkspaces.length === 1 &&
    ALLOWED_PERMISSIONS.includes(
      apiKeyData.apiKeyWorkspaces[0].permission as (typeof ALLOWED_PERMISSIONS)[number]
    )
  );
};

const handleApiKeyAuthentication = async (request: NextRequest, apiKey: string) => {
  const apiKeyData = await validateApiKey(apiKey);

  if (!apiKeyData) {
    return responses.notAuthenticatedResponse();
  }

  if (!apiKeyData.lastUsedAt || apiKeyData.lastUsedAt <= new Date(Date.now() - 1000 * 30)) {
    // Fire-and-forget: update lastUsedAt in the background without blocking the response
    updateApiKeyUsage(apiKeyData.id).catch((error) => {
      console.error("Failed to update API key usage:", error);
    });
  }

  const rateLimitError = await checkApiKeyRateLimit(request, apiKeyData.id);
  if (rateLimitError) return rateLimitError;

  if (!isValidApiKeyEnvironment(apiKeyData)) {
    // This legacy endpoint returns a single workspace's (environment's) details, so it only works
    // for keys scoped to exactly one workspace. Organization-only keys (no workspace) and keys with
    // multiple workspaces land here — point them at the v2 endpoint that returns full permissions.
    return responses.badRequestResponse(
      "This endpoint only supports API keys that are scoped to a single workspace. Use GET /api/v2/me to inspect organization-level API keys or keys with access to multiple workspaces."
    );
  }

  return buildWorkspaceResponse(apiKeyData);
};

const handleSessionAuthentication = async () => {
  const sessionUser = await getSessionUser();

  if (!sessionUser) {
    return responses.notAuthenticatedResponse();
  }

  const rateLimitError = await checkRateLimit(sessionUser.id);
  if (rateLimitError) return rateLimitError;

  const user = await prisma.user.findUnique({
    where: { id: sessionUser.id },
    select: {
      id: true,
      name: true,
      email: true,
      emailVerified: true,
      createdAt: true,
      updatedAt: true,
      twoFactorEnabled: true,
      identityProvider: true,
      notificationSettings: true,
      locale: true,
      lastLoginAt: true,
      isActive: true,
    },
  });

  return Response.json(user);
};

export const GET = async (request: NextRequest) => {
  const headersList = await headers();
  const apiKey = headersList.get("x-api-key");

  if (apiKey) {
    return handleApiKeyAuthentication(request, apiKey);
  }

  return handleSessionAuthentication();
};
