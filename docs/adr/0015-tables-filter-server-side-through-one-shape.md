# Every table filters on the server through one filter shape

Every list table on the shared table toolbar (Feedback Records, Surveys, Contacts, Attributes, Workflows, Segments, Creatives, Responses and the Summary that shares its filter) filters, sorts, searches and counts on the server, and all of them describe active filters with one shape: a list of `{ property, operator, values }`, combined with AND. That shape is written to the page URL in the `/api/v3` query syntax, one key per value (`filter[<property>][<operator>]=a&filter[<property>][<operator>]=b`) because a value may itself hold a comma, so the URL a user shares is the query the table sends, and one codec, one chip renderer and one Advanced filter serve every table. Each table only declares its filter properties and translates the shape for its backend (Prisma, or the Hub for Feedback Records). This holds even for tables small enough to load whole, such as Attributes and Segments, because the match count and every filter should mean the same thing on every table, and a client-side path would be a second implementation to keep in step.

## Considered Options

- **Filter small, fully loaded tables in the browser**: rejected; it splits behaviour by table size and needs a second filter engine.
- **Keep filter state in browser storage or React state**: rejected; filters that silently stick across visits make a filtered list look like the full one, and state that a reload loses cannot be shared.
- **A compact custom URL encoding**: rejected; it needs a second parser and a translation step to every API.

## The one exception: relative dates

A date preset is kept by name in the URL (`filter[createdAt][preset]=last_7_days`) and a custom range as calendar dates, so a shared link stays relative to the day it is opened. Just before the request they are resolved to ISO `gte`/`lte` bounds in the organization's reporting time zone. The public API only ever receives absolute dates.

## Consequences

- Attributes and Segments gain `/api/v3` list endpoints with filters, sort, paging and a total count, and Contacts gets a new one.
- Whatever a table that reads a `/api/v3` list can filter by has to be expressible as a v3 query parameter, so new filter properties there are public API changes held to v3's compatibility rules. Responses and Summary are exempt: their filters stay on the internal endpoints (below), so a new Responses filter is not a public API change.
- Surveys, Workflows and Creatives stop remembering filters between visits, and their old `formbricks-*-filters` storage keys are removed on the next visit. Sort lives in the URL with the filters (`sortBy`, omitted for the table's default); only column choices stay in browser storage.
- Responses and Summary share the filter through the URL; they stay on the internal session endpoints (ADR 0059), translating their rules into the existing response filter criteria so the table, count, Summary and downloads all run the same where-builder. Responses does not move onto `/api/v3/responses`: that read is keyset-paged on indexed columns with an allow-listed filter set, so its filters stay a separate, index-backed public contract.
- Every v3 list a table reads counts only on request: `meta.totalCount` is computed when the call sends `includeTotalCount=true` (the toolbar's first page does, follow-up pages don't). Workflows gained this opt-in count with the toolbar; before, it had no count at all. Single-field searches use `filter[<field>][contains]` like the rest of v3; `search` stays only where one box matches several fields (contacts, attribute keys). Attribute filters use the shared operator words (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `contains`).
- Quick-filter value lists come from a bounded per-property endpoint, never from loading every row. Responses reads one property's seen values (attributes, text hidden fields, variables and meta fields) from `/api/internal/surveys/{surveyId}/responses/filter-values` when that property is opened, a page and a search at a time; its fixed lists (status, tags, quotas, choices) stay local.
