import "server-only";

export const AUTHORIZATION_RESOURCE_CATEGORIES = {
  AUTHENTICATION_OR_APPLICATION: "authentication_or_application",
  DIRECT_AUTHORIZATION_RESOURCE: "direct_authorization_resource",
  PARENT_DERIVED_OR_DATA_INTEGRITY: "parent_derived_or_data_integrity",
  PUBLIC_OR_OUT_OF_SCOPE: "public_or_out_of_scope",
  RELATIONSHIP_OR_GRANT_SOURCE: "relationship_or_grant_source",
  WORKSPACE_INHERITED_RESOURCE: "workspace_inherited_resource",
} as const;

type TResourceCategory =
  (typeof AUTHORIZATION_RESOURCE_CATEGORIES)[keyof typeof AUTHORIZATION_RESOURCE_CATEGORIES];

/**
 * Non-runtime review inventory for every Prisma model.
 *
 * `FeedbackDirectory` is the product's “Feedback Dataset”. Charts and workflows inherit workspace
 * authorization; chart `createdBy` is metadata, not ownership. Feedback records live in Hub rather than
 * Prisma and remain protected by dataset/workspace authorization plus tenant and integrity checks.
 */
export const PRISMA_AUTHORIZATION_RESOURCE_INVENTORY = {
  Account: "authentication_or_application",
  ActionClass: "workspace_inherited_resource",
  ApiKey: "relationship_or_grant_source",
  ApiKeyWorkspace: "relationship_or_grant_source",
  // Read through the survey's read access, and only by the user who requested it (ENG-6862).
  AttachmentExport: "parent_derived_or_data_integrity",
  AuthzedProjectionOutbox: "authentication_or_application",
  AuthzedProjectionScopeState: "authentication_or_application",
  // Projected into SpiceDB as `brand_kit` (ADR-0068): managed by the organisation's owners and managers,
  // used in the workspaces it is available in. `BrandKitWorkspace` sources its `workspace` edges.
  BrandKit: "direct_authorization_resource",
  // Files a kit keeps after their workspace is deleted; read only through the kit (ENG-7667).
  BrandKitRetainedFile: "parent_derived_or_data_integrity",
  BrandKitWorkspace: "relationship_or_grant_source",
  Chart: "workspace_inherited_resource",
  Contact: "workspace_inherited_resource",
  ContactAttribute: "parent_derived_or_data_integrity",
  ContactAttributeKey: "workspace_inherited_resource",
  // Organisation configuration with no SpiceDB definition of its own (ENG-7491): managed through its
  // organisation, and its contacts, keys and segments are read through the workspaces that use it.
  ContactDirectory: "parent_derived_or_data_integrity",
  // Creatives are authorized at the workspace level with no SpiceDB definition of their own
  // (`modules/ee/creatives/lib/authorization.ts`); their triggers, languages and counts follow the creative.
  Creative: "workspace_inherited_resource",
  CreativeDailyPageStat: "parent_derived_or_data_integrity",
  CreativeDailyStat: "parent_derived_or_data_integrity",
  CreativeLanguage: "parent_derived_or_data_integrity",
  CreativeTrigger: "parent_derived_or_data_integrity",
  Dashboard: "direct_authorization_resource",
  // A Dashboard page is projected into SpiceDB with its team limits (ADR-0060); `DashboardPageTeam` and
  // `TeamDashboard` are the limits it is projected from.
  DashboardPage: "direct_authorization_resource",
  DashboardPageTeam: "relationship_or_grant_source",
  DashboardWidget: "parent_derived_or_data_integrity",
  DataMigration: "public_or_out_of_scope",
  // A system queue of cleanup work (Hub records, storage files) left by deletes; no user reads it.
  DeletionCleanup: "authentication_or_application",
  Display: "parent_derived_or_data_integrity",
  // A survey's distributions are authorized through their survey, like survey invites.
  Distribution: "parent_derived_or_data_integrity",
  EmbeddedData: "parent_derived_or_data_integrity",
  // A workspace's display names for its imported fields (ENG-7323); written behind the workspace's
  // read-write Dashboards check, read with the workspace's charts.
  EmbeddedFieldLabel: "workspace_inherited_resource",
  FeedbackDirectory: "direct_authorization_resource",
  // A Feedback Dataset's Dashboard Viewer access (ADR-0061): written behind Access Control write on the
  // dataset's organization, and turned into the signed Cube claim that narrows a Dashboard Viewer's records.
  FeedbackDirectoryViewerCondition: "parent_derived_or_data_integrity",
  FeedbackDirectoryWorkspace: "relationship_or_grant_source",
  FeedbackSource: "parent_derived_or_data_integrity",
  FeedbackSourceFieldMapping: "parent_derived_or_data_integrity",
  FeedbackSourceFormbricksMapping: "parent_derived_or_data_integrity",
  FeedbackSourceSurveyScope: "parent_derived_or_data_integrity",
  // The instance-setup marker (ENG-7313): one system row, written by the first sign-up, read by nobody.
  InstanceSetup: "authentication_or_application",
  // The generated setup token (ENG-7531): one encrypted system row, deleted once the instance is set up.
  InstanceSetupToken: "authentication_or_application",
  Integration: "workspace_inherited_resource",
  Invite: "authentication_or_application",
  // Member attribute values an invite carries (ENG-7468); written behind the organization's
  // `manage_access`, copied onto the membership on acceptance, deleted with the invite.
  InviteAttributeValue: "parent_derived_or_data_integrity",
  Language: "parent_derived_or_data_integrity",
  KnowledgeGraph: "direct_authorization_resource",
  KnowledgeGraphRevision: "parent_derived_or_data_integrity",
  // Member attributes (ENG-7468): keys and values are organization settings, read behind
  // `organization.manage` / `read_access` and written behind `manage_access`
  // (`app/api/v3/lib/organization-access.ts`); values are deleted with their membership.
  MemberAttributeKey: "parent_derived_or_data_integrity",
  MemberAttributeValue: "parent_derived_or_data_integrity",
  // A user's grant to an MCP client and its organization & workspace selections (ENG-7149, ADR-0041).
  McpGrant: "relationship_or_grant_source",
  McpGrantOrganization: "relationship_or_grant_source",
  McpGrantWorkspace: "relationship_or_grant_source",
  Membership: "relationship_or_grant_source",
  OnlineUpgradeState: "authentication_or_application",
  Organization: "direct_authorization_resource",
  OrganizationBilling: "authentication_or_application",
  // Marks a setup Checkout session as finalized, so it upgrades the organization once (ENG-7090). Written
  // only by the server while finalizing; never read or listed for a user.
  OrganizationSetupCheckout: "authentication_or_application",
  OutboundEmailAudit: "authentication_or_application",
  OutboundEmailAuditErasureIntent: "authentication_or_application",
  // This is a Prisma model name and a classification label, not a credential or credential value.
  PasswordResetToken: "authentication_or_application", // NOSONAR
  Response: "direct_authorization_resource",
  ResponseQuotaLink: "parent_derived_or_data_integrity",
  // Data retention (ENG-3697) is organisation configuration and its history: every row is authorized
  // through its organisation (and, for exemptions, the survey's `read` too), never as an ACL of its own.
  RetentionExemption: "parent_derived_or_data_integrity",
  RetentionNotice: "parent_derived_or_data_integrity",
  RetentionPolicy: "parent_derived_or_data_integrity",
  RetentionRun: "parent_derived_or_data_integrity",
  RetentionRunItem: "parent_derived_or_data_integrity",
  RetentionSurveyRestore: "parent_derived_or_data_integrity",
  Segment: "workspace_inherited_resource",
  Session: "authentication_or_application",
  Survey: "direct_authorization_resource",
  SurveyAttributeFilter: "parent_derived_or_data_integrity",
  SurveyEmbeddedData: "parent_derived_or_data_integrity",
  SurveyFollowUp: "parent_derived_or_data_integrity",
  // Survey invites have no SpiceDB definition of their own: every read and write is authorized through
  // the survey they belong to (`read` to list and read, `write` to create, change, revoke and delete).
  SurveyInvite: "parent_derived_or_data_integrity",
  SurveyLanguage: "parent_derived_or_data_integrity",
  // Like invites, a preview link is authorized through its survey: `read` to get the address, `write` to
  // turn it on, off or reset it.
  SurveyPreviewLink: "parent_derived_or_data_integrity",
  SurveyQuota: "parent_derived_or_data_integrity",
  SurveyTrigger: "parent_derived_or_data_integrity",
  // Who a survey is shared with (ADR-0117), managed through the survey's `change_visibility`.
  SurveyTeamCollaborator: "relationship_or_grant_source",
  SurveyUserCollaborator: "relationship_or_grant_source",
  Tag: "workspace_inherited_resource",
  TaxonomyContextDelivery: "parent_derived_or_data_integrity",
  TaxonomyContextDeliveryCursor: "authentication_or_application",
  TagsOnResponses: "parent_derived_or_data_integrity",
  Team: "direct_authorization_resource",
  TeamDashboard: "relationship_or_grant_source",
  TeamUser: "relationship_or_grant_source",
  TwoFactor: "authentication_or_application",
  User: "authentication_or_application",
  VerificationToken: "authentication_or_application",
  Webhook: "workspace_inherited_resource",
  Workflow: "workspace_inherited_resource",
  WorkflowRun: "parent_derived_or_data_integrity",
  WorkflowRunLog: "parent_derived_or_data_integrity",
  WorkflowSample: "parent_derived_or_data_integrity",
  WorkflowSchedule: "parent_derived_or_data_integrity",
  WorkflowSecret: "parent_derived_or_data_integrity",
  WorkflowVersion: "parent_derived_or_data_integrity",
  Workspace: "direct_authorization_resource",
  WorkspaceTeam: "relationship_or_grant_source",
  jwks: "authentication_or_application",
  oauthAccessToken: "authentication_or_application",
  oauthClient: "authentication_or_application",
  oauthClientAssertion: "authentication_or_application",
  oauthClientResource: "authentication_or_application",
  oauthConsent: "authentication_or_application",
  oauthRefreshToken: "authentication_or_application",
  oauthResource: "authentication_or_application",
} as const satisfies Readonly<Record<string, TResourceCategory>>;

/** Audit-only targets use a separate namespace so each target and each Prisma model is classified once. */
export const AUDIT_TARGET_AUTHORIZATION_RESOURCE_INVENTORY = {
  actionClass: "workspace_inherited_resource",
  apiKey: "relationship_or_grant_source",
  // Audits writes to a brand kit, projected into SpiceDB like its Prisma model above (ADR-0068).
  brandKit: "direct_authorization_resource",
  chart: "workspace_inherited_resource",
  contact: "workspace_inherited_resource",
  contactAttributeKey: "workspace_inherited_resource",
  // Created and updated by organization owners and managers (ENG-7497), like its Prisma model above.
  contactDirectory: "parent_derived_or_data_integrity",
  creative: "workspace_inherited_resource",
  cubeQuery: "parent_derived_or_data_integrity",
  dashboard: "direct_authorization_resource",
  dashboardPage: "direct_authorization_resource",
  dashboardWidget: "parent_derived_or_data_integrity",
  // Authorized through the distribution's survey, like its Prisma model above.
  distribution: "parent_derived_or_data_integrity",
  // Every write to a shared Embedded Data field is authorized as `workspace.read` / `workspace.write`
  // against the workspace resolved from the row, so the audit target inherits from the workspace even
  // though the Prisma model also carries survey-owned rows. Promoting one by its survey
  // (`promoteSurveyEmbeddedFieldOperation`) asks for `survey.write` first.
  embeddedData: "workspace_inherited_resource",
  feedbackDirectory: "direct_authorization_resource",
  feedbackRecord: "parent_derived_or_data_integrity",
  feedbackSource: "parent_derived_or_data_integrity",
  file: "workspace_inherited_resource",
  integration: "workspace_inherited_resource",
  invite: "authentication_or_application",
  knowledgeGraph: "direct_authorization_resource",
  language: "parent_derived_or_data_integrity",
  mcpGrant: "relationship_or_grant_source",
  memberAttributeKey: "parent_derived_or_data_integrity",
  memberAttributes: "parent_derived_or_data_integrity",
  membership: "relationship_or_grant_source",
  organization: "direct_authorization_resource",
  quota: "parent_derived_or_data_integrity",
  response: "direct_authorization_resource",
  retentionExemption: "parent_derived_or_data_integrity",
  retentionPolicy: "parent_derived_or_data_integrity",
  retentionRun: "parent_derived_or_data_integrity",
  segment: "workspace_inherited_resource",
  survey: "direct_authorization_resource",
  // Authorized through the invite's survey, like its Prisma model above.
  surveyInvite: "parent_derived_or_data_integrity",
  tag: "workspace_inherited_resource",
  taxonomyTopic: "parent_derived_or_data_integrity",
  team: "direct_authorization_resource",
  twoFactorAuth: "authentication_or_application",
  user: "authentication_or_application",
  webhook: "workspace_inherited_resource",
  workflow: "workspace_inherited_resource",
  workspace: "direct_authorization_resource",
  workspaceTeam: "relationship_or_grant_source",
} as const satisfies Readonly<Record<string, TResourceCategory>>;
