# Feature access is decided per feature

One lookup in `modules/entitlements` answers, for an organization and a feature, On, Upsell or Hidden. There is no product per organization. Every gated feature gets a key in the one vocabulary, including audit logs, SSO, SAML, two-factor, creatives, whitelabel, brand kits and 1 GB uploads. Behaviour that is hard-coded per way of running today (audit logs always on Cloud, SAML never on Cloud, bulk invite and custom CSS always on a self-hosted instance) becomes fixed entries in the same constant that lists what is for sale online. The access map for every feature is worked out once per request on the server and handed to layouts and components. Multi-org stays outside the lookup, because it belongs to the instance, not to one organization.

## Considered Options

- **A product per organization** (Formbricks Surveys or Experience Suite): rejected because it adds a second variable next to Cloud or self-hosted, and customers already buy single modules.
- **Keeping the 21 helpers in license-check**: rejected because each feature keeps its own check and its own upsell code, and nothing can be read or tested in one place.
- **A fourth answer for Creatives' wind-down**: rejected because the wind-down depends on whether creatives exist, not on the plan; it stays its own check beside the lookup.

## Consequences

- The license-check helpers first become thin wrappers around the lookup, then go call site by call site. Wrappers left when the project ships are a follow-up.
- Hidden is enforced in each module's route-group layout, which answers not found; the navigation reads the same answers.
- The list of what is for sale online is in code, per way of running. Nothing is stored or set in the app.
- The new keys are added to the legacy Stripe products by script, with a dry run first, and keys are only ever added there. The code has no alias from an old key to a new one.
