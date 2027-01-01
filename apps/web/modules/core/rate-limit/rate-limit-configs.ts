import { WEBHOOK_CALLS_PER_MINUTE_PER_WORKFLOW } from "@formbricks/workflows";

/**
 * `failClosed: true` marks the abuse limits: email-sending, account and organization creation, and the
 * brute-force guards. They refuse while Redis is unavailable instead of letting everything through; every
 * other limit fails open so an outage does not take the app down with it
 * (docs/adr/0016-abuse-limits-fail-closed.md).
 */
export const rateLimitConfigs = {
  // Authentication endpoints - stricter limits for security
  auth: {
    // Wrong passwords per account (SEC-18), keyed on the hashed address and charged only on a failure, so a
    // correct sign-in never spends it. The per-IP limit is Better Auth's own `/sign-in/email` rule. 10 is far
    // beyond a person's typos but ends a guess run spread over many IPs; the 15-minute window is also the
    // longest a stranger who trips it can lock the owner out of password sign-in (SSO and reset stay open).
    loginFailuresPerAccount: {
      interval: 900,
      allowedPerInterval: 10,
      namespace: "auth:login:account",
      failClosed: true,
    }, // 10 failures per 15 minutes
    signup: { interval: 3600, allowedPerInterval: 30, namespace: "auth:signup", failClosed: true }, // 30 per hour
    // Setup token attempts on an instance without an administrator (ENG-7531). Apart from sign-up, so a
    // mistyped token does not use up the attempts to create the account.
    setupToken: { interval: 3600, allowedPerInterval: 30, namespace: "auth:setup-token", failClosed: true }, // 30 per hour
    forgotPassword: { interval: 3600, allowedPerInterval: 5, namespace: "auth:forgot", failClosed: true }, // 5 per hour
    // Mail a single account can receive from forgot-password (reset link or SSO hint), keyed by user id, so
    // rotating IPs cannot flood one inbox (ENG-3640). Checked after the response, so hitting it is
    // invisible. Three covers a user who retries a couple of times while the 30-minute link is still live.
    forgotPasswordPerAccount: {
      interval: 3600,
      allowedPerInterval: 3,
      namespace: "auth:forgot:account",
      failClosed: true,
    }, // 3 per hour
    // Keep redemption independent so requesting an email cannot exhaust the budget to use its token.
    resetPassword: {
      interval: 3600,
      allowedPerInterval: 5,
      namespace: "auth:reset-password",
      failClosed: true,
    }, // 5 per hour
    verifyEmail: { interval: 3600, allowedPerInterval: 10, namespace: "auth:verify", failClosed: true }, // 10 per hour
    // Verification email anyone can request for one account, keyed by user id. Below that email's
    // per-recipient cap of 5, so a signed-in resend always has room left (ENG-3823).
    verifyEmailPerAccount: {
      interval: 3600,
      allowedPerInterval: 3,
      namespace: "auth:verify:account",
      failClosed: true,
    }, // 3 per hour
    // The SAML callback parses the posted XML before it can tell an IdP from a stranger (ENG-3973), so this caps
    // how often one IP can make it parse. Generous on purpose: every SAML sign-in at a company behind one NAT
    // address lands here, often in a burst at the start of the day. The markup budget is the real bound.
    samlCallback: { interval: 60, allowedPerInterval: 120, namespace: "auth:saml-callback" }, // 120 per minute
  },

  // API endpoints - higher limits for legitimate usage
  api: {
    v1: { interval: 60, allowedPerInterval: 100, namespace: "api:v1" }, // 100 per minute (Management API)
    v2: { interval: 60, allowedPerInterval: 100, namespace: "api:v2" }, // 100 per minute
    v3: { interval: 60, allowedPerInterval: 100, namespace: "api:v3" }, // 100 per minute
    // The dashboard's own `/api/internal` routes, per signed-in user: every page load, refetch and open tab
    // reads through here, where the server actions and server-rendered pages they replace had no per-user
    // bucket. Writes also charge their own budget (`actions.stateMutation` and the like) on top.
    internal: { interval: 60, allowedPerInterval: 600, namespace: "api:internal" }, // 600 per minute
    v3StateMutation: {
      interval: 60,
      allowedPerInterval: 120,
      namespace: "api:v3:state-mutation",
    }, // 120 per minute per principal — the API twin of `actions.stateMutation`, for batch writes that fan out to the response pipeline
    mcpAuth: { interval: 60, allowedPerInterval: 30, namespace: "api:mcp:auth", failClosed: true }, // 30 per minute
    // Calls to one workflow's Webhook Secret URL (ENG-7167), keyed by workflow id and counted only once
    // the token matched, so callers without the URL cannot spend it. The default API number, in a
    // namespace of its own. The organization-wide and daily-run quotas are configurable and live in
    // `modules/ee/workflows/lib/webhook/limits.ts`.
    v3WorkflowWebhook: {
      interval: 60,
      allowedPerInterval: WEBHOOK_CALLS_PER_MINUTE_PER_WORKFLOW,
      namespace: "api:v3:workflow-webhook",
    }, // 100 per minute per workflow, the number the trigger panel shows
    // The same number, checked before the database is read and keyed by workflow id plus a prefix of the
    // token's SHA-256 hash (never the token): every wrong token spends its own budget, not the real
    // caller's, while a token repeated past the limit still never reaches the database.
    v3WorkflowWebhookToken: {
      interval: 60,
      allowedPerInterval: WEBHOOK_CALLS_PER_MINUTE_PER_WORKFLOW,
      namespace: "api:v3:workflow-webhook:token",
    }, // 100 per minute per workflow and token
    // "Send test request" on a workflow HTTP request step (ENG-7179): each one is a real outbound call,
    // so a principal gets 30 a minute, REST and MCP together. An outbound-abuse limit: it refuses while
    // Redis is down rather than letting unlimited calls out (ADR 0016).
    v3WorkflowTestRequests: {
      interval: 60,
      allowedPerInterval: 30,
      namespace: "api:v3:workflow-test-request",
      failClosed: true,
    }, // 30 per minute per user or API key
    // A Test run of a workflow's draft (ENG-7181): it sends nothing, but each one saves a run and walks
    // the whole workflow inside the request, so a principal gets 30 a minute, REST and MCP together.
    v3WorkflowTestRuns: {
      interval: 60,
      allowedPerInterval: 30,
      namespace: "api:v3:workflow-test-run",
    }, // 30 per minute per user or API key
    v3SurveyGenerate: {
      interval: 60,
      allowedPerInterval: 10,
      namespace: "api:v3:surveys:generate",
    }, // 10 per minute (AI survey generation)
    internalAiTranslate: {
      interval: 60,
      allowedPerInterval: 60,
      namespace: "api:internal:ai-translations",
    }, // 60 per minute per user — "Translate all missing" sends one call after another, each up to three model batches of one language
    v3SurveyVisibility: {
      interval: 60,
      allowedPerInterval: 10,
      namespace: "api:v3:surveys:visibility",
    }, // 10 per minute per actor — a loop of workspace → restricted must not be able to arm the freshness guard (ENG-3282)
    v3SurveysFullList: {
      interval: 60,
      allowedPerInterval: 30,
      namespace: "api:v3:surveys:full-list",
    }, // 30 per minute per principal, on top of v3 — one `view=full` page carries up to 50 whole survey
    // documents, so 30 pages is 1,500 surveys a minute: ample for an export, far below 100 full pages
    v3CustomCss: {
      interval: 60,
      allowedPerInterval: 60,
      namespace: "api:v3:custom-css",
    }, // 60 per minute per principal, on top of v3 — custom CSS processing is synchronous and CPU-bound, and
    // the editor validates ~300 ms after typing stops, so normal editing stays far below this
    v3ChartQueries: {
      interval: 60,
      allowedPerInterval: 600,
      namespace: "api:v3:charts:queries",
    }, // 600 per minute per user or API key, instead of v3 — chart data, preview and field values (ENG-6586).
    // Sized for dashboards: every widget fetches its own data, so a page load is one query per chart.
    v3DashboardExport: {
      interval: 600,
      allowedPerInterval: 20,
      namespace: "api:v3:dashboards:export",
    }, // 20 per 10 minutes per user or API key, instead of v3 — one download reads every chart of a dashboard and
    // up to 5,000 responses of each Response table (ENG-8568). Each chart also spends one from v3ChartQueries.
    v3ChartQueriesInFlight: {
      interval: 120,
      allowedPerInterval: 20,
      namespace: "api:v3:charts:in-flight",
    }, // At most 20 chart queries running at once per user or API key, so one caller cannot fill the shared
    // Cube's queue with 60-second queries. An in-flight limit (`in-flight.ts`), not a window: `interval` is
    // each slot's lease, twice the query timeout, after which a slot a crashed pod never released frees itself.
    // So a slot covers one Cube query: an operation running several (a dashboard filter's value list) takes
    // one per query, never one across them all.
    v3SurveyInviteCreateCalls: {
      interval: 60,
      allowedPerInterval: 600,
      namespace: "api:v3:survey-invites:create",
    }, // 600 create calls per minute per user or API key, instead of v3 — REST and MCP share it (spec 5.2).
    // Starting values: the load test before release fixes them.
    v3SurveyInvitesCreated: {
      interval: 60,
      allowedPerInterval: 60_000,
      namespace: "api:v3:survey-invites:created",
    }, // 60,000 invites per minute per user or API key, counted by rows, beside the call budget above:
    // one call makes 1 to 1,000 invites, so 100,000 take about two minutes.
    v3MemberAttributesBulk: {
      interval: 60,
      allowedPerInterval: 20,
      namespace: "api:v3:member-attributes:bulk",
    }, // 20 per minute per principal, on top of v3 — one bulk request writes up to 500 members' values (ENG-7473)
    internalChartGeneration: {
      interval: 60,
      allowedPerInterval: 1,
      namespace: "api:internal:charts:generate",
    }, // 1 per minute per user — bounds concurrent and repeated LLM-backed chart generations
    internalDatasetPurge: {
      interval: 3600,
      allowedPerInterval: 5,
      namespace: "api:internal:feedback-datasets:purge",
    }, // 5 per hour — irreversible and dataset-wide; nobody legitimately purges more often than that
    internalRetentionExport: {
      interval: 3600,
      allowedPerInterval: 10,
      namespace: "api:internal:retention-runs:export",
    }, // 10 per hour — each export streams an organisation's whole retention history (data retention)
    internalFeedbackCsvImport: {
      interval: 60,
      allowedPerInterval: 10,
      namespace: "api:internal:feedback-sources:csv-import",
    }, // 10 per minute per user — each upload is parsed and written to the Hub in full (up to the file cap)
    internalHeicConversion: {
      interval: 60,
      allowedPerInterval: 20,
      namespace: "api:internal:heic-conversions",
    }, // 20 per minute per user, instead of v3 — each conversion decodes a whole photo in process; the
    // dashboard converts one per HEIC file a user picks, so a person never comes near this
    client: { interval: 60, allowedPerInterval: 100, namespace: "api:client" }, // 100 per minute (Client API)
    clientEnvironment: {
      interval: 60,
      allowedPerInterval: 1000,
      namespace: "api:client:environment",
    }, // 1000 per minute per environment (Client API)
    clientCreativeEvents: {
      interval: 60,
      allowedPerInterval: 600,
      namespace: "api:client:creative-events",
    }, // 600 per minute per IP — the SDK sends one creative events request per page view (ENG-4000);
    // an office or carrier NAT puts many visitors behind one IP, and a request over it is dropped
    // silently, so this only bounds a client flooding the counters
  },

  // Server actions - varies by action type
  actions: {
    emailUpdate: { interval: 3600, allowedPerInterval: 3, namespace: "action:email", failClosed: true }, // 3 per hour
    // A signed-in user asking for a reset link to their own address. Its own budget rather than
    // forgot-password's per-account one, which strangers can spend for any address (ENG-3823).
    passwordResetRequest: {
      interval: 3600,
      allowedPerInterval: 3,
      namespace: "action:password-reset-request",
      failClosed: true,
    }, // 3 per hour
    accountDeletion: {
      interval: 3600,
      allowedPerInterval: 5,
      namespace: "action:account-delete",
      failClosed: true,
    }, // 5 per hour
    surveyFollowUp: {
      interval: 3600,
      allowedPerInterval: 50,
      namespace: "action:followup",
      failClosed: true,
    }, // 50 per hour
    sendLinkSurveyEmail: {
      interval: 3600,
      allowedPerInterval: 10,
      namespace: "action:send-link-survey-email",
      failClosed: true,
    }, // 10 per hour
    // Wrong PINs per survey, whatever IP they come from (ENG-7095). A PIN is 4 characters, so the per-IP
    // limit below lets a proxy pool exhaust it in minutes. Charged on a wrong guess only; a right one is
    // refunded, so respondents never spend it. 20 per 15 minutes caps a guess run at 1,920 a day, about five
    // days for all 10,000 values. The cost is that someone who knows the survey id can keep the PIN screen
    // refusing everyone for the rest of a window by spending the budget: the PIN gate holds, availability of
    // that one gate does not. The budget is shared by every respondent, so a large audience typing 20 wrong
    // PINs in one window locks the right ones out too until it passes. The window is kept short for that reason.
    validateSurveyPinFailuresPerSurvey: {
      interval: 900,
      allowedPerInterval: 20,
      namespace: "action:validate-survey-pin:survey",
      failClosed: true,
    }, // 20 failures per 15 minutes per survey
    validateSurveyPin: {
      interval: 60,
      allowedPerInterval: 10,
      namespace: "action:validate-survey-pin",
      failClosed: true,
    }, // 10 per minute — prevents brute-force PIN guessing
    // Setup, enable and disable of 2FA each check a password or a code, so without a limit a session holder
    // had an unthrottled password oracle and unlimited TOTP guesses (SEC-18). One budget per user covers all
    // three. A normal pass is two or three calls; 10 an hour leaves room for typos, and a 6-digit code at
    // 10 guesses an hour is out of reach. Only the account's own session can spend it.
    twoFactorManage: {
      interval: 3600,
      allowedPerInterval: 10,
      namespace: "action:two-factor-manage",
      failClosed: true,
    }, // 10 per hour per user
    webhookTest: { interval: 60, allowedPerInterval: 10, namespace: "action:webhook-test" }, // 10 per minute per user — each call makes the server send a signed request to an external URL
    webhookSecretReveal: {
      interval: 60,
      allowedPerInterval: 30,
      namespace: "action:webhook-secret-reveal",
    }, // 30 per minute per user — a read; its own budget so revealing a secret never spends the workspace's write budget
    licenseRecheck: { interval: 60, allowedPerInterval: 5, namespace: "action:license-recheck" }, // 5 per minute
    unsplash: { interval: 60, allowedPerInterval: 30, namespace: "action:unsplash" }, // 30 per minute per user — bounds one account exhausting the instance-wide UNSPLASH_ACCESS_KEY quota
    inviteMember: {
      interval: 3600 * 24,
      allowedPerInterval: 50,
      namespace: "action:invite-member",
      failClosed: true,
    }, // 50 recipients per day per org; trusted limits are resolved per organization
    // The same recipient allowance, counted per inviting user across all their organizations. A
    // per-org budget alone is reset by creating another organization, so one account could mail
    // thousands of recipients through throwaway orgs.
    inviteMemberPerUser: {
      interval: 3600 * 24,
      allowedPerInterval: 50,
      namespace: "action:invite-member:user",
      failClosed: true,
    },
    // Per user. Creating an organization is free and each one starts with fresh per-org budgets, so
    // an unbounded create-and-delete loop is a way around every per-org limit.
    createOrganization: {
      interval: 3600 * 24,
      allowedPerInterval: 5,
      namespace: "action:create-organization",
      failClosed: true,
    }, // 5 per day
    // One action is at most three model calls, and the editor runs up to AI_TRANSLATION_ACTIONS_PER_RUN (20) actions back to back for a
    // full survey. 30 a minute leaves room for that and a second run, and stops a loop draining the
    // provider quota every tenant shares (SEC-19).
    generateExampleResponses: {
      interval: 60,
      allowedPerInterval: 1,
      namespace: "action:generate-example-responses",
    }, // 1 per minute per user — closes the multi-click race and bounds LLM spend
    integrationMutation: {
      interval: 60,
      allowedPerInterval: 30,
      namespace: "action:integration-mutation",
    }, // 30 per minute per user — one save or delete per UI interaction, so this bounds a readWrite
    // member churning integration rows (each write hits the provider config and the audit log) without
    // getting in the way of legitimate mapping edits
    feedbackSourceMutation: {
      interval: 60,
      allowedPerInterval: 60,
      namespace: "action:feedback-source-mutation",
    }, // 60 per minute per user
    historicalResponseImport: {
      interval: 3600,
      allowedPerInterval: 10,
      namespace: "action:historical-response-import",
    }, // 10 per hour per user — bounds repeated full-survey imports
    feedbackDirectoryMutation: {
      interval: 60,
      allowedPerInterval: 60,
      namespace: "action:feedback-directory-mutation",
    }, // 60 per minute per user
    feedbackRecordDeletion: {
      interval: 60,
      allowedPerInterval: 100,
      namespace: "action:feedback-record-deletion",
    }, // 100 per minute per user — supports deliberate bulk deletion while bounding abuse
    stateMutation: {
      interval: 60,
      allowedPerInterval: 120,
      namespace: "action:state-mutation",
    }, // 120 per minute per organization/workspace — shared guard for authenticated settings writes
  },

  storage: {
    upload: { interval: 60, allowedPerInterval: 5, namespace: "storage:upload" }, // 5 per minute
    uploadPerWorkspace: {
      interval: 60,
      allowedPerInterval: 100,
      namespace: "storage:upload:workspace",
    }, // 100 per minute per workspace
    delete: { interval: 60, allowedPerInterval: 5, namespace: "storage:delete" }, // 5 per minute
    // One attachment export streams thousands of objects out of S3, so it is bounded far more tightly
    // than a CSV download. Charged inside the route's handler, on the download path only, so the
    // client's dryRun pre-flight does not spend a download's allowance — see the route for why that
    // cannot go through the wrapper's customRateLimitConfig.
    attachmentsExport: {
      interval: 600,
      allowedPerInterval: 3,
      namespace: "storage:attachments-export",
    }, // 3 downloads per 10 minutes
    // The Export modal's download (ENG-6792): a full pass over a survey's responses, in the app's own
    // process. Charged on the download path only; the modal's count requests are not.
    responsesExport: {
      interval: 600,
      allowedPerInterval: 20,
      namespace: "storage:responses-export",
    }, // 20 exports per 10 minutes: enough to try settings, not enough to loop a full pass over a survey
  },
} as const;
