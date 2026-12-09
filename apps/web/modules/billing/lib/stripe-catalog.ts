import "server-only";

export const CLOUD_STRIPE_FEATURE_LOOKUP_KEYS = {
  CUSTOM_REDIRECT_URL: "custom-redirect-url",
  CUSTOM_LINKS_IN_SURVEYS: "custom-links-in-surveys",
  FOLLOW_UPS: "follow-ups",
  HIDE_BRANDING: "hide-branding",
  QUOTA_MANAGEMENT: "quota-management",
  RBAC: "rbac",
  SPAM_PROTECTION: "spam-protection",
  CONTACTS: "contacts",
  AI_SMART_TOOLS: "ai-smart-tools",
  FEEDBACK_DIRECTORIES: "feedback-directories",
  DASHBOARDS: "dashboards",
  WORKFLOWS: "workflows",
  DATA_RETENTION: "data-retention",
  BULK_INVITE: "bulk-invite",
  // ENG-2949: Custom CSS additions/edits on Cloud (Scale). Self-hosted needs no license for it.
  CUSTOM_CSS: "custom-css",
  // ENG-7845 (ADR 0070): keys for features that borrow another check today. The license-check helpers
  // keep reading the old check until ENG-7847 moves them; legacy products get the keys by script (E23).
  CREATIVES: "creatives",
  WHITELABEL: "whitelabel",
  BRAND_KITS: "brand-kits",
  UPLOADS_1GB: "uploads-1gb",
  // ADR 0071: a Cloud organization whose plan carries this is a contract and never sees an upsell.
  CONTRACT: "contract",
} as const;
