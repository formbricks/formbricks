import { z } from "zod";

export const UNKNOWN_DATA = "unknown";

// Define as const arrays
export const ZAuditTarget = z.enum([
  "segment",
  "survey",
  "workflow",
  "webhook",
  "user",
  "contactAttributeKey",
  "workspaceTeam",
  "team",
  "actionClass",
  "response",
  "contact",
  "organization",
  "tag",
  "workspace",
  "language",
  "invite",
  "membership",
  "twoFactorAuth",
  "apiKey",
  "integration",
  "file",
  "quota",
  "chart",
  "dashboard",
  "dashboardWidget",
  "dashboardPage",
  "cubeQuery",
  "feedbackDirectory",
  "feedbackRecord",
  "taxonomyTopic",
  "feedbackSource",
  "embeddedData",
  "creative",
  // Data retention (ENG-3615): an organisation's policies, its exemptions, and the History export.
  "retentionPolicy",
  "retentionExemption",
  "retentionRun",
  // A user's grant to an MCP client (ENG-7149): created on Allow, deleted on Revoke.
  "mcpGrant",
  // An organization's contact directory (ENG-7497): created and updated in organization settings.
  "contactDirectory",
  "knowledgeGraph",
  // Dashboard Access Control (ENG-7473): an organization's Member attribute keys, and members' and
  // invites' values for them (one bulk write is one event).
  "memberAttributeKey",
  "memberAttributes",
  // A survey invite (ENG-7789): one entry to a link survey, made through the Invites API or its MCP
  // tools. Not the same as the invite target above, which is an invitation to join an organization.
  "surveyInvite",
  // An organization's brand kit (ENG-7662): created, edited and deleted in organization settings.
  "brandKit",
  // One way a link survey is shared (ENG-8345), changed through the Distributions API or its MCP tools.
  // Publish, pause and resume are `updated` with the status before and after; unarchive is `restored`.
  "distribution",
]);
export const ZAuditAction = z.enum([
  "created",
  "updated",
  "deleted",
  "archived",
  "restored",
  "signedIn",
  "merged",
  "verificationEmailSent",
  "createdFromCSV",
  "copiedToOtherWorkspace",
  "addedToResponse",
  "removedFromResponse",
  "createdUpdated",
  "subscriptionAccessed",
  "subscriptionUpdated",
  "twoFactorVerified",
  "emailVerified",
  "jwtTokenCreated",
  "authenticationAttempted",
  "authenticationSucceeded",
  "passwordVerified",
  "twoFactorAttempted",
  "twoFactorRequired",
  "emailVerificationAttempted",
  "userSignedOut",
  "passwordReset",
  "bulkCreated",
  // Destroys every record a resource holds while keeping the resource itself. Distinct from
  // "deleted" (the resource is gone) and from "updated" (nothing is lost) so a purge is unambiguous
  // in the audit trail.
  "purged",
  "queried",
  // A bulk export of stored data out of the product (e.g. the response-attachment ZIP). Distinct
  // from "queried": this leaves the system as files the actor keeps.
  "exported",
  "sso_recovery_started",
  "sso_recovery_completed",
  "sso_recovery_failed",
  // ENG-3282: a survey's visibility changed through `POST /api/v3/surveys/{id}/visibility`.
  "visibilityChanged",
  // ENG-8495: a survey's preview link was turned on or off (`previewLinkEnabled` says which), or reset so
  // that its old address stopped working. Neither event holds the address.
  "previewLinkChanged",
  "previewLinkReset",
  // Data retention (ENG-3615): the sweep switches an inactive member off, an admin switches them back on,
  // and an exemption ends early. Expiry by date is not an event.
  "deactivated",
  "reactivated",
  "revoked",
  // Workflows Part 2 (ENG-7179): an HTTP request's secret header value stored or replaced (the header
  // name only, never the value), and a "Send test request" call (host and status).
  "secretHeaderSet",
  "secretHeaderReplaced",
  "testRequestSent",
  // ENG-7181: a Test run of a workflow's draft started (run id and outcome only, never the payload).
  "testRunStarted",
  // ENG-7177: a workflow's Webhook Secret URL was replaced; the old URL stopped working.
  "webhookUrlRegenerated",
  // ENG-7484: an Owner or Manager opened a dashboard as a chosen member sees it (View as). Read-only.
  "viewedAs",
]);
export const ZActor = z.enum(["user", "api", "system"]);
export const ZAuditStatus = z.enum(["success", "failure"]);

// Use template literal for the type
export type TAuditTarget = z.infer<typeof ZAuditTarget>;
export type TAuditAction = z.infer<typeof ZAuditAction>;
export type TActor = z.infer<typeof ZActor>;
export type TAuditStatus = z.infer<typeof ZAuditStatus>;

export const ZAuditLogEventSchema = z.object({
  actor: z.object({
    id: z.string(),
    type: ZActor,
  }),
  action: ZAuditAction,
  target: z.object({
    id: z.string().or(z.undefined()),
    type: ZAuditTarget,
  }),
  status: ZAuditStatus,
  timestamp: z.iso.datetime(),
  organizationId: z.string(),
  // Explicit sentinels cover capture opt-out, system events, and untrusted forwarding chains.
  ipAddress: z.string(),
  userAgent: z.string(),
  changes: z.record(z.string(), z.any()).optional(),
  eventId: z.string().optional(),
  apiUrl: z.url().optional(),
});

export type TAuditLogEvent = z.infer<typeof ZAuditLogEventSchema>;
