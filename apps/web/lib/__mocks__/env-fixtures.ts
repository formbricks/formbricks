export const ORIGINAL_ENV = process.env;

export const setTestEnv = (overrides: Record<string, string | undefined> = {}) => {
  process.env = {
    ...ORIGINAL_ENV,
    NODE_ENV: "test",
    DATABASE_URL: "https://example.com/db",
    ENCRYPTION_KEY: "12345678901234567890123456789012",
    HUB_API_URL: "https://hub.formbricks.local",
    HUB_API_KEY: "test-hub-api-key",
    CUBEJS_API_URL: "https://cube.formbricks.local",
    CUBEJS_API_SECRET: "cube-secret",
    BETTER_AUTH_SECRET: undefined,
    NEXTAUTH_SECRET: undefined,
    AUTHZED_CONSISTENCY: undefined,
    AUTHZED_ENABLED: undefined,
    AUTHZED_ENDPOINT: undefined,
    AUTHZED_INSECURE: undefined,
    AUTHZED_SYSTEM_KEY: undefined,
    AUTHZED_TOKEN: undefined,
    MCP_OAUTH_JWKS_URL: undefined,
    MCP_CIMD_ALLOWED_CLIENT_IDS: undefined,
    MCP_CIMD_ENABLED: undefined,
    MCP_DCR_ALLOWED_REDIRECT_URIS: undefined,
    AI_TIMEOUT_MULTIPLIER: undefined,
    SES_CONFIGURATION_SET: undefined,
    SES_EMAIL_ENVIRONMENT: undefined,
    EMAIL_SEND_AUDIT_ENABLED: undefined,
    EMAIL_SEND_AUDIT_BUCKET: undefined,
    EMAIL_SEND_AUDIT_KMS_KEY_ARN: undefined,
    EMAIL_SEND_AUDIT_HMAC_KEY_ARN: undefined,
    ...overrides,
  };
};
