# Glossary

Domain terms the code and architecture reviews use. Only terms specific to Formbricks belong here: no general
programming or UI concepts, and no implementation details.

## Tenancy

**Workspace** — The tenant unit inside an organization: surveys, API key permissions and stored files belong to exactly one. Its contacts belong to its contact directory, which other workspaces can share. It replaced the older project and its environments. _Avoid_: environment, project.

**Contact directory** — The organization-level set of contacts, their attribute keys and public segments that its workspaces share. An archived directory has no workspaces and keeps its contacts out of view; an active one may have none. A workspace uses at most one; a contact is matched by email or by userId, fixed when the directory is made, and one userId is one contact across all its workspaces. _Avoid_: contact list, audience, directory alone (it clashes with the Feedback Dataset's internal name).

**Organization invite** — An invitation for a person to join an organization as a Member, accepted through its own link. A bare "invite" means this only in organization and member settings; everywhere else say which one. _Avoid_: member invite, team invite, user invite; survey invite (a different thing, see Survey links and invites).

## Plans and feature access

**Feature** — One thing an organization can have or lack, such as Contacts, Workflows or 1 GB uploads. The unit every access decision is made for. _Avoid_: entitlement (in copy), capability, add-on.

**Module** — A navigation section made of features: Analyze, Act or Creatives. A module disappears when none of its features is shown. _Avoid_: product, app, area.

**Feature access** — What an organization gets for one feature: **On** (its license or plan includes it), **Upsell** (not included, but for sale online) or **Hidden** (neither: not in the navigation, and its pages are not found). Decided per feature, never per organization. _Avoid_: gate, locked, enabled/disabled, entitlement state.

**Upsell** — The one offer shown for a feature with Upsell access, as a card or an inline row, with one button to the plan page: Billing on Cloud, the License page on a self-hosted instance. A member who is not an Owner or Manager sees it without the button. _Avoid_: upgrade prompt, paywall, teaser.

**Contract** — An organization whose plan or license is a negotiated deal rather than a self-serve plan. It never sees an upsell; a feature its contract lacks is Hidden. On a self-hosted instance every paid license not marked Lite or Pro is a contract. _Avoid_: enterprise customer, custom plan, Scale.

**Self-serve plan** — A plan anyone can buy online: Free and Pro on Cloud; Community (no license), the free Lite license and the Pro license on a self-hosted instance. _Avoid_: tier, standard plan.

**Legacy plan** — A Cloud plan from an earlier price list, such as Hobby, the old Pro or Scale. It keeps its features and limits and can switch to Pro, with no way back. Hobby reads as Free. _Avoid_: old plan, grandfathered plan.

**Experience Suite** — The name on the price list and plan pages for the modules sold by people, not online. Never a state an organization is in. _Avoid_: enterprise edition, product mode.

## MCP access

**MCP client** — An app that connects to Formbricks over MCP on a user's behalf, such as Claude or ChatGPT. Product prose may call it an agent; UI copy and code say MCP client. _Avoid_: OAuth app, integration, connection.

**Grant** — What one user allows one MCP client to do: its organization & workspace access and an access level per permission. The user sets it on the consent screen and edits it on Authorized apps; a change applies to the client's next call, and Revoke ends it. It only ever narrows what the user may do, never widens it, so an MCP client also loses what the user loses. _Avoid_: authorization (that means permission checks), consent (the screen, not the record), access grant, connection.

**Organization & workspace access** — Which organizations and workspaces a grant reaches: **All access** (every organization the user belongs to, now or later), **Only selected organizations** (including workspaces created in them later) or **Only selected workspaces** (exactly those). Anything outside it does not exist for the MCP client. _Avoid_: scope, reach, resource access.

**Permission** — One row of a grant: a kind of data, such as Surveys or Responses, with its access level. _Avoid_: scope (the OAuth string), data model, resource.

**Access level** — How far a permission or a collaborator goes: **No access**, **Read** or **Write**. Write includes Read, and includes deleting. A permission with only read tools offers No access and Read. _Avoid_: role, privilege.

**Category** — A group of permissions shown as one expandable row, such as Surveys (Surveys, Creatives, Survey styling). _Avoid_: area, permission group.

**Audience** — The category for contacts, their attribute keys, segments and action classes. It names only this category, never a contact directory. _Avoid_: contacts (for the category).

**Preset** — A one-click setting for every permission at once: Read-only, Select all (the highest level each permission offers) or Deselect all. _Avoid_: shortcut, template.

**Scope** — The OAuth string an MCP client requests, such as `surveys:write`. It caps what a grant can give that client; it is not the grant itself. _Avoid_ (in UI copy): scope, for anything the user picks.

## Account security

**Second factor** — Proof besides the password that the person signing in owns the account: an authenticator code or a backup code. _Avoid_: MFA, OTP.

**Authenticator code** — The six-digit code an authenticator app shows, which changes every 30 seconds. Each code works once. _Avoid_ (in user-facing text): TOTP, two-factor code.

**Backup code** — One of the single-use codes a user saves when turning on 2FA, for when the authenticator isn't available. _Avoid_: recovery code.

**2FA enrollment** — A user's 2FA setup. It is pending from the password step until the first authenticator code confirms it, then active until turned off. _Avoid_: registration, activation.

## Survey runtime

**Display** — One showing of a survey to a respondent, whether or not they answer it. Showing it again so they can continue a response in progress doesn't add another.

**Block** — One card of a survey holding one or more elements. Logic rules and a fallback hang off a block.

**Element** — One input inside a block, which the editor calls a question. Its id, which the editor shows as Question ID, is the key responses are stored under, so it never changes once a survey is published.

**Choice id** — The stable id of one option of a choice element. Survey logic and show-if compare it, never the label, whose text differs per language. The editor shows it as Option ID.

**Default language** — A survey's fallback language, used wherever another language has no translation.

**Preferred languages** — The languages a respondent's browser or device lists, most preferred first. A survey uses them only when Use the respondent's language by default is on and no language was set through the SDK. _Avoid_: browser language (only the web case), device language, locale.

**Form fields element** — An element that asks for several short text answers on one card, each in a form field the creator defines. UI copy says "Form fields". Contact Info and Address are separate elements with fixed fields. _Avoid_: form question, multiple textboxes, text entry form, custom fields question.

**Form field** — One labelled text input inside a Form fields element, with its own label, placeholder, input type and required setting. Its answer is kept, exported and read on its own. _Avoid_: sub-question, textbox, input, field (alone: a chart-query term).

**Signature element** — An element where the respondent signs, by drawing or by typing their name, and the owner gets the signature as one image with the response. UI copy says "Signature". _Avoid_ (in code and domain talk): signature question, signature field, e-signature (it carries no legal-signature claim).

**Signed** — A Signature element is signed when the tab the respondent is on holds a real signature; a bare tap or a blank name doesn't count. Logic conditions read "is signed" / "is not signed".

**Original photo** — A photo exactly as the respondent picked it for a File Upload question, before any photo optimization.

**Photo optimization** — Shrinking a respondent's photo in their browser before it is uploaded. A File Upload question's own setting, which the editor shows as "Optimize photos": off unless the survey's author turns it on. Only the optimized copy is stored, without the original photo's metadata (capture time, location, camera details); when optimization fails or saves nothing, the original photo is uploaded instead. _Avoid_: compression, image processing.

**Ending** — A card shown when the survey finishes. A response records the ending it finished on.

**Block flow** — The decision of where a respondent goes after submitting a block: the block's logic rules (first jump wins), then the block's fallback, then the next block in order. A jump to a deleted block or ending is ignored. Going back does not follow block flow: it retraces the respondent's path.

**Show-if** — A condition that decides whether a respondent sees a block, an element, a choice, or a matrix row or column. An item whose show-if fails is not shown, which is different from shown and skipped. _Avoid_: display logic, visibility rule, conditional display.

**Hidden option** — A choice, matrix row or matrix column retired on a live survey instead of deleted: never shown again, keeping its id and earlier answers. It is not a show-if that never matches. _Avoid_: deleted option, disabled option.

**Not shown** — What a respondent never saw because of a show-if, a hidden option, or a question left with no options. Recorded on the response while they answer, never worked out later from the current rules. A question passed over is skipped, and one never reached is a drop-off; neither is not shown. _Avoid_: skipped (for hidden items), hidden (for responses).

**Carried-forward options** — The options a question carries forward from an earlier question: the options picked there, keeping their ids and answer codes, each shown only if it was picked in the source, and kept in sync with it. The question's own options follow them. When the respondent typed text into the source's "Other", that text takes the place of the question's own "Other" as an option ready to pick; picking it stores the text, so results read it as Other plus that text. The survey stores the link as `optionsCopiedFrom`. _Avoid_: copied options, piped options.

**Start logic** — The rules that run before the respondent sees the first block: they can screen out to an ending, jump, set a value, mark the response Low quality or pre-select an answer. The editor labels it "Before the first question". _Avoid_: pre-qualification logic, pre-Q1 logic.

**Embedded Data** — Values stored on a response that the respondent didn't type: set by rules, links, invites or the SDK. A survey invite holds its own Embedded Data until its response exists. _Avoid_: invite values, invite data, predefined Embedded Data (an invite's is plain Embedded Data).

**Set value** — The rule action that writes a computed Embedded Data field from a fixed value, an answer, another field or an expression. The editor names it "Set value" whether or not the rule has a condition; a rule with none reads "Always". _Avoid_: assign, variable update, calculation, "Set a value".

**Pre-select answer** — The rule action that opens a later single select, multi select or free text question with an answer already given: options picked by id, or a value typed in. The respondent can change it, and the response stores only what their page submits, so a question on a page they never see has no answer. It never writes Embedded Data; that is Set value. _Avoid_: default answer, default value, prefill (that is the URL parameter).

**Expression** — A formula a Set value computes from answers, Embedded Data fields and fixed values, using arithmetic and a fixed list of functions. A rule's conditions never contain one. _Avoid_: formula, script.

## SDKs

**SDK** — What a customer installs to show surveys in their site or app: Web, iOS, Android, React Native or Flutter. Each one is a shell with SDK Core inside.

**SDK Core** — The one code base with all the business logic, which every SDK runs: a web build inside the web shell and a mobile build the mobile shells download. It has its own version. _Avoid_: brain, mobile core.

**Business logic** — The rules SDK Core owns: which survey to show and when, setup, sync, the update queue and the saved data.

**Shell** — The platform part of an SDK. It runs SDK Core and does what SDK Core asks: storage, network calls, showing the survey and logging.

**Web shell** — The browser shell, served by the Formbricks server as one file with SDK Core inside.

**Old JS Core** — The web SDK from before SDK Core. Deprecated, and deleted at 7.0.

**Old SDK** — Any SDK version from before SDK Core. Its requests carry no `sdk` parameter. _Avoid_: legacy SDK, old shell.

**Renderer** — The part that draws the survey a shell shows.

**Bridge contract** — The fixed set of JSON messages and data shapes between SDK Core and a shell. It only grows by adding (ADR 0070).

**Runtime baseline** — What SDK Core may assume from any JS engine: the JS language (`Promise`, `JSON`, `Date`, `Math`, `Intl`) plus `setTimeout` and `clearTimeout`. Everything else goes through the bridge.

**Feature** — An optional bridge message a shell says it understands when it starts SDK Core. SDK Core never sends one the shell didn't list.

**Protocol** — SDK Core's major version, as the bridge states it. A shell runs only copies of its own protocol.

**Set up** — The state of an SDK that has workspace data it can target with, either just fetched or saved and still valid.

**Targeting list** — The newest of a workspace's live app surveys up to a limit, plus any older one a creative opens or a Pop-up holds, with what SDK Core needs to decide whether one shows (triggers, display rules, segment and languages) and where it shows, but no content. _Avoid_: targeting document, environment state.

**Storage shape** — The one JSON shape every SDK saves, the one the web saved before SDK Core.

**Old SDK data** — The values an Old SDK saved on the device, handed to SDK Core once, at the first start after the update.

**Migration marker** — The flag a shell saves once it has handed Old SDK data over, so the migration never runs twice.

**Bundled copy** — The SDK Core file shipped inside an SDK release, which a mobile shell falls back to.

**Stored copy** — The last downloaded SDK Core file that passed the hash check, kept on the device.

**Manifest** — The server's list of SDK Core copies, each with its protocol, version and SHA-256.

**Loader** — The part of a mobile shell that picks, downloads and checks SDK Core copies.

**JS loader** — The `@formbricks/js` package, which only fetches the web shell. _Avoid_: loader (that is the mobile shell's part).

**Conformance script** — The fake SDK Core every shell runs in its real engine to prove it follows the bridge contract.

## Dashboards

**Feedback Record** — One piece of feedback in the normalized store behind Unify Feedback, whatever source it came from.

**Feedback Dataset** — The set of Feedback Records a chart reads from. A chart reads exactly one, fixed when the chart is created. _Avoid_: feedback directory, tenant (internal names only).

**Chart** — One saved visualisation of one Feedback Dataset: a chart type, a query and display settings. It belongs to a workspace and can sit on any number of dashboards.

**Chart query** — What a chart computes: its measures, dimensions, time dimensions, filters, order and limit over its Feedback Dataset's fields. A Response table's query names columns instead of measures and dimensions. Kept apart from the chart's display settings. _Avoid_: chart spec, definition (when only the query is meant).

**Field** — A measure or dimension a chart query can use, such as NPS score. The fields callers may use are the ones the field catalog lists. _Avoid_: member, column.

**Field catalog** — The published list of fields a chart query may use, with each field's kind, type, label and filter options. A field not in the catalog is refused.

**Date range** — The window of collection dates a chart shows: a named preset (`last 7 days`), all time, or a pair of calendar dates, always read in the organization's display time zone. A date range given when reading a chart's data replaces the one saved on the chart.

**Answer filter** — A chart filter rule on how the same submission answered another question in the chart's Feedback Dataset, such as "NPS where Delivery is Late". A submission that skipped that question never matches, not even an "is not" rule. _Avoid_: sibling filter, response-wide filter.

**Dashboard** — A named grid of widgets in a workspace. Its charts can come from different Feedback Datasets.

**Dashboard page** — A tab of a dashboard. Every dashboard has at least one; an upgraded dashboard opens as one page called "Overview". A page can be limited to selected teams, and then only those teams' Dashboard Viewers can open it, in the app, by link, and through the API and MCP. A page limited to no team, or whose limited teams were all deleted, is open to no Dashboard Viewer; it never reopens to all of them on its own. Owners, Managers and Members see every page. _Avoid_: tab (in code), section, sheet.

**Widget** — One block on one Dashboard page: a chart's placement, or a layout block (an image, a text block or a separator). Each has a position, size and order on the page's grid. A chart sits on a page at most once, but can sit on several pages of one dashboard; removing a widget keeps the chart. User-facing copy says "chart" or names the block. _Avoid_: placement, tile, panel.

**Dashboard filter** — A filter on one field and operator that a dashboard's editors pin to the dashboard's top bar, shared by everyone who opens it: an Open filter or a Locked filter. It applies to every chart on the dashboard, except that Key drivers leaves out a person's Topic picks, and only ever narrows what a chart's own saved filters let through, never widens it. A chart whose Feedback Dataset lacks the field shows no data and says it cannot be filtered by it. _Avoid_: global filter, slicer.

**Open filter** — A Dashboard filter whose value each person picks for themselves (their **filter pick**). The editor may set default picks that everyone starts on; "Clear my filters" puts them back. _Avoid_: preset filter, viewer filter, changeable filter.

**Locked filter** — A Dashboard filter whose values the editors set and nobody else can change or remove. _Avoid_: fixed filter, data lock.

**Response table** — A chart type with one row per response, showing the answers, embedded data and other fields the editor picks as columns, newest first. Responses that answered none of its questions are left out unless the editor shows them. A column can cover the same question from several surveys. _Avoid_: record table, response ticker, comments table.

**Key drivers** — A chart type that shows, per Topic or Subtopic, how many points it moves NPS or CSAT: the score of all responses minus the score of the responses that don't mention it. Topics with fewer records of that score than the chart's minimum are left out. _Avoid_: impact on score, driver analysis, relative importance.

**Record count** — "N records" under a chart, in its tooltips and in the Excel file: how many Feedback Records its numbers rest on. A score counts the records of that score. _Avoid_: answers, n =, base.

**Comparison period** — The earlier period a big number is compared with: the previous period, or the same period last year. For a calendar range such as "This month", the previous period is the same days of the calendar period before; for any other range it is the period of the same length right before. _Avoid_: benchmark, baseline.

**Dashboard Viewer** — An organization role that can only read the dashboards of the workspaces its teams are granted, pick values in their Open filters, add filters of its own and download their data. A team can limit its Dashboard Viewers to selected dashboards of its workspaces (a **team dashboard limit**), which only ever narrows the team's workspace grant. It never sees surveys, contacts, or the Responses and Feedback Records pages; it reads comments only where a chart on a dashboard shows them, within its Dashboard Viewer access. It never runs a chart query of its own: only the saved charts on dashboards and pages it can see. Capitalized wherever it names the role. _Avoid_: viewer, read-only member (a Member on a read team still sees raw data).

**Member** — A person's membership of an organization: their role, teams and Member attributes. _Avoid_: user (the account, which can hold several memberships), contact (a survey respondent).

**Member attribute** — A named value on a Member, such as Country, from an organization-wide list of keys that Owners and Managers define. A Member can hold several values for one key. The built-in Email attribute is always the login email. Set in Member settings, by CSV, or through the API; MCP only reads them. _Avoid_: user attribute, contact attribute (contacts are respondents), property.

**Dashboard Viewer access** — The conditions on a Feedback Dataset that decide which of its records a Dashboard Viewer sees: each condition says a record field equals one of the viewer's values for a Member attribute, and they combine with "all" or "any". Matching ignores case and surrounding spaces; a viewer with no value for the attribute matches nothing. A dataset without conditions shows Dashboard Viewers every record. It never binds Owners, Managers or Members. _Avoid_: row rule, row-level security, data lock (in code and copy).

**View as** — How an Owner or Manager opens a dashboard as a chosen Member sees it: their pages, their records and their locked chips. Read-only, and audited. _Avoid_: impersonate, log in as.

## Tables and filtering

**Filter property** — Something a table can be filtered by, such as Status, Source or one contact attribute. Each table publishes its own filter properties; a property not published there cannot be filtered on. _Avoid_: field (a chart-query term), filter attribute, filter key, column.

**Quick filter** — A filter made by ticking values of one filter property from a list. A row matches when it has any of the ticked values.

**Filter rule** — One Advanced filter row: a filter property, an operator and a value, such as `Number value > 8`.

**Filter chip** — The visible token for one active quick filter or one filter rule. A row has to match every chip; there is no OR between chips.

**Match count** — How many rows match the active filters and search in total, not how many are loaded. Large counts may stop at a cap and read as "at least". _Avoid_: result count, loaded rows.

## Creatives

**Creative** — A page element Formbricks shows on a customer's site next to surveys (a Feedback button, a Banner or a Pop-up), with its own content, look, display rules and schedule. It is separate from the survey it may open or show. _Avoid_: widget, prompt, intercept, launcher.

**Pop-up** — A creative that opens in the middle of the page, over a backdrop, on its own or when a Feedback button or a Banner opens it, and shows content built from Sections. It can hold one Intercept survey, which then runs inside it from its first card to its ending, or one Button, never both. A Pop-up that holds a survey opens on its own only when that survey's Display & Recontact options allow it. _Avoid_: overlay (names the backdrop), modal, lightbox, pop-over, intercept (the survey type it can hold, not the Pop-up).

**Section** — A band of a Pop-up that holds its content items, one above the other. It has a background (none, a color or a photo), places its content left, in the middle or right, and can draw a content background behind the items only, such as a white card on a photo. Sections stack and do not nest. _Avoid_: block (a card of a survey), row, container, column.

**Content item** — One piece of a Pop-up's content inside a Section: an Image, a Headline, a Text, a Survey or a Button. The editor shows no noun for it: its button reads "Add content" and each row is named by its type. _Avoid_: block, element (a question in a survey), widget (a part of a dashboard).

**Destination** — What a creative opens when pressed: a survey, a link or, for a Feedback button and a Banner, a Pop-up. A Banner without a button has none, and neither has a Pop-up without a Button. The survey a Pop-up holds is not a Destination: it runs inside the Pop-up and nothing is pressed to open it. The editor labels it "On click". _Avoid_: action, on-click action, target.

**Show on** — What makes a creative appear: **Every page view** (the default) or **When an action fires**. A creative left with no action never shows; it never falls back to every page. A Pop-up has a third choice, **Only when a creative opens it**. _Avoid_: trigger mode.

**Show when** — The conditions on the page, the visit and the device that must hold for a creative to show. Surveys use the same conditions.

**Impression** — One page view on which a creative was shown. Showing it again on the same page doesn't add another; a new page (including a single-page-app route change) does. _Avoid_: view, display (a Display is a survey being shown).

**Click** — One press on a creative that opened its Destination. On a Pop-up that holds a survey, the visitor sending their first answers. Closing a creative is not a Click. A press always opens the Destination, whatever the Show when of a Pop-up or the Display & Recontact options of a survey say. _Avoid_: conversion, interaction.

## Recoding and exports

**Question code** — The short, readable name of a question, such as `q1`, used in exported data, webhooks, and prefill and start-at links. Integrations key on it, not on the element's id. Set automatically and editable until the survey is published. _Avoid_: variable name, question number, question ID (when the readable name is meant).

**Field code** — The short, readable name of one form field, such as `q5_1`, used as its column in exports and its key in webhooks and integrations. Defaults to the question code plus the field's position; editable until the survey is published. _Avoid_: sub-code, column name, answer code (that is an option's code).

**Answer code** — The short code of one answer option, or one matrix row or column, such as `1` or `98`. Defaults to 1…n, is unique within its question and is never reused. Scale questions (NPS, rating, CSAT, CES) use their number instead. The editor section that holds them is labelled "Recode". _Avoid_: option code, value.

**Published** — A survey that has left draft: active, paused or completed. From then on its codes and question types are locked, options that existed at launch cannot be deleted, and each option text is locked until an editor unlocks it.

**Earlier text** — Text an option had in one language before it was changed on a published survey. Answers given with it still belong to that option. _Avoid_: alias, old label, label history.

**Standard export** — Today's CSV or Excel file, which the export modal's default settings reproduce unchanged.

**Analysis export** — Any export that is not the Standard export: codes for questions or answers, any analysis option, or an SPSS syntax file. It leaves Low quality responses out by default.

**Datamap** — The codebook that comes with an Analysis export: one row per column and per answer code, with the question text, type and labels.

**Unmapped value** — An answer that matches neither the text nor an earlier text of any option of its question. An Analysis export keeps it as given and lists it, instead of coding it or counting it as Other.

**Outcome** — The single status of a response. It is empty unless a reviewer or a survey rule sets one; Low quality is the only value for now.

**Low quality** — The outcome of a response that should not count. A reviewer or a survey rule sets it, only a reviewer undoes it, nothing is deleted, and the response drops out of the Analysis export and of Dashboards. _Avoid_: rejected, deleted.

## Brand kits

**Brand kit** — An organization-level look for surveys, Pop-ups and respondent emails: a theme, a logo, custom CSS, a favicon, a link preview image and an email style, with an "Allow survey-level styling" lock. It is available in all workspaces or in selected ones; every survey, every Pop-up and every Send email step uses exactly one. A survey shown inside a Pop-up wears the Pop-up's kit, not its own. _Avoid_: theme, look & feel, workspace styling, brand.

**Workspace default kit** — The brand kit a workspace's new surveys, new Pop-ups and new Send email steps start with. Changing it does not move existing surveys, Pop-ups or steps. _Avoid_: workspace theme, workspace kit.

**Organization default kit** — The brand kit a new workspace starts with as its Workspace default kit. An organization has at most one; without one, a new workspace gets a fresh kit. _Avoid_: global kit, main kit.

**Email style** — The part of a brand kit that sets how respondent emails look: a logo, six colors (Buttons and links, Button text, Card background, Card text, Canvas background, Canvas text), an email-safe font and footer text. Each field but the font and the footer text follows the kit's survey style until an owner sets it. _Avoid_: email theme, email template, email branding.

**Respondent email** — An email sent to someone who answers or is invited to answer a survey: a workflow's Send email, a follow-up and the verification email of a link survey. It wears its brand kit's email style. _Avoid_: customer email, survey email.

**Team email** — An email sent to an organization's members about their work: member invites, invite accepted, response notifications, export notices, retention notices and the survey embed preview email, which goes to the member who asked for it. It always keeps the full Formbricks look, logo included; no brand kit applies to it. The survey card inside the preview email is the exception: it shows the survey in its own styling. Sign-in and account emails are neither team nor respondent emails. _Avoid_: internal email, notification email.

**Survey-level styling** — A survey's own styling, logo and custom CSS, turned on with "Use custom styling for this survey". It applies only while the survey's brand kit allows it; a locked kit ignores it but keeps it. _Avoid_: survey theme, style overwrite, override styling.

## Survey import and export

**Formbricks file** — A survey's content saved as a file (`.formbricks.json`) that imports into any workspace, organization or instance. It carries the survey's structure and logic, not its styling or settings. _Avoid_: JSON export, survey JSON.

**Match** — The survey an import offers to update: the survey a Formbricks file or an Excel export was exported from, when it is in the current workspace, not archived, and one the importing user can edit. Only a match offers Update; anything else becomes a new survey.

**Update** — Importing a matched Formbricks file or Excel export over that survey's content. The survey keeps its ID, status, responses, settings and styling. An active survey is never updated. _Avoid_: re-import (which also covers creating a new survey), overwrite, import into existing.

**Reference** — Something a survey points at that lives outside it in its workspace: an action class a trigger uses, a contact attribute key in targeting, a shared hidden field or variable. A Formbricks file carries enough of each to find or recreate it in another workspace. Media is not a reference: the file keeps only a link to each image or video on the source instance.

**Document import** — Importing a Word, Excel or CSV questionnaire, read with AI. An Excel file is one when it is no Excel export of a survey the user may update. Texts come across word for word; the AI decides structure, types and logic only. _Avoid_: AI import (Qualtrics import also uses AI).

**Qualtrics import** — Importing a Qualtrics export (`.qsf`), read with AI.

**File label** — The name a file gives a question: a Qualtrics export tag such as `Q1a`, or the number or name a Word, Excel or CSV questionnaire puts on it. An import uses it as the question's code when it can. _Avoid_: question label, export tag (outside Qualtrics), variable name.

**Import report** — The warnings and notes an import shows before anything is created or updated: what was removed, changed or needs a check.

**Skipped question** — In an import, a question of the file that the import could not bring over (not a respondent's skipped answer, see Not shown). The import report names it by its file label, the start of its text and a plain reason; the editor keeps listing it, in that browser, until dismissed. _Avoid_: unmapped question, dropped element.

**Excel export** — A survey written as a workbook for reviewers and translators: one row per question and option, one column per language, plus a Survey sheet of its properties. It is not a Formbricks file, but it names its survey: imported back, it matches that survey, its rows match the survey's texts by id, and it only changes and adds, never removes.

## Survey access

**Visibility** — Whether a survey is **Restricted** (its survey owner, its collaborators, and the organization's Owners and Managers can see it) or **Visible to workspace** (everyone in its workspace can). It says nothing about who can answer a survey. _Avoid_: private, hidden, public.

**Survey owner** — The member who controls a survey's visibility and collaborators, normally the one who created it. The organization's Owners and Managers can change both too, without being its survey owner. _Avoid_: author, creator, owner alone (it clashes with the organization role).

**Collaborate** — The dialog on a survey where its visibility and its collaborators are set. It opens from the survey's row menu, and when a Restricted draft is activated. _Avoid_: share, share panel, permissions.

**Collaborator** — A team or a member added to a survey with an access level, Read or Write, which applies while the survey is Restricted. Only teams and members with access to the survey's workspace can be added, a collaborator never gets more than that access, and one that loses it entirely stops being a collaborator for good. _Avoid_: grant, shared team, named sharing, invitee.

## Survey links and invites

**Distribution** — One way a link survey is shared, with its own link, settings and numbers: a Link, QR code, Social post, Website embed or Email embed. A link survey has one or more, and every response to it belongs to one. A distribution is Draft until it's published, then Active, Paused or Archived; one with responses can't be deleted. Only a Link holds survey invites, whether anyone with its link may answer or only people with an invite. _Avoid_: collector, channel, share, campaign; distribution for an app survey's display settings.

**Survey link** — Any link that opens a link survey: the link of a distribution, or an invite link. Single-use and personal links made before distributions keep working. Each survey's first distribution is named "Survey link" by default; that is a name, not a kind of link. _Avoid_: share link, public link.

**Multi-use link** — The link of a distribution that anyone with the link may answer: it takes any number of responses. A survey can have several. _Avoid_: public link, shared link, normal link, anonymous link.

**Single-use link** — An older kind of survey link that carries a single-use ID and takes one response per ID. No longer made: generating links makes survey invites without a contact. Links made before keep working until 7.0. _Avoid_: one-time link, unique link; single-use for a survey invite.

**Personal link** — An older kind of survey link made for one contact of a segment. The app no longer makes them: inviting a contact or a segment makes a survey invite for each contact. The Management API v2 still does. Links made before keep working until 7.0. Its long form is "personal survey link". _Avoid_: contact link, individual link; personal link for an invite link.

**Survey invite** — One entry to a link survey that is answered once: it has at most one response, and an unfinished response is continued when its link is opened again. It belongs to one Link distribution of its survey. The API, a Create survey invite step, the Link's invite list or a contact's page makes it, with a contact or without one, and making one sends nothing. An invite doesn't outlive its response: deleting the response deletes the invite, and only an invite without a response can be deleted by itself. Say "invite" wherever a survey or workflow is the context; code says `SurveyInvite`. _Avoid_: invitation, personal link, token, recipient (nothing is sent to anyone); anonymous invite (say "without a contact"); single-use, one-time or unique for "answered once"; resume or restore for "continue" (see Continue); a bare `Invite` in code (the organization invite).

**Finish later** — The setting "Allow respondents to finish later", which lets a respondent leave a survey and continue their response in progress later. Each distribution of a link survey has its own, on for a new one; a Website & App survey has one, off for a new one. Survey invites don't need it: they can always be continued. _Avoid_: save & resume, save and continue, resume, caching.

**Response in progress** — An unfinished response that its respondent can still continue. Once that is no longer possible, it is kept as a partial response. _Avoid_: saved progress, resumable response, draft, open response.

**Incomplete survey responses** — The Finish later setting for how long a response stays in progress, counted from the respondent's last answer. It doesn't apply to survey invites, which have an expiry of their own. _Avoid_: keep progress for, resume window; expiry (an invite's).

**Continue** — To go on with a response in progress when its respondent comes back: the survey opens on the first page they never submitted, with the earlier answers shown. A survey invite continues in any browser that opens its link, while the link still opens; every other response only in the browser or app it was started in, while Finish later is on. _Avoid_: resume, restore, pick up; save and continue (the respondent does nothing to save).

**Restart** — The respondent's control next to "Progress saved", which opens the survey empty on its first page once confirmed. The earlier answers stay as a partial response; on a survey invite, which has at most one response, they are deleted. _Avoid_: reset, start over, reset progress.

**Invite link** — The survey link of one survey invite. It names its invite by a token alone, so the invite's contact and Embedded Data are never in the link. _Avoid_: personal link, unique link, individual link, magic link, token link.

**Preview link** — A survey's one link for reviewing it without a Formbricks account, off until someone who can edit the survey turns it on. It opens a link survey or a web/app survey in any status and in every survey language, and saves nothing. It is not a survey link: no one answers through it, and it belongs to the survey itself. Turning it off keeps the address for the next time; **Reset** replaces the address, and the old one stops working for good. _Avoid_: test link, share link, draft link, public link; survey link for a preview link; revoke for turning it off or resetting it (see Revoke).

**Link parameter** — A key and value after a survey link's address that the link survey reads for itself, such as the language, a prefilled answer, the question to start at, `source` or a UTM value. An invite stores none: a Create survey invite step adds them to its invite link from a fixed list of keys, as its Extra link parameters, and anyone holding the link can read and change them. _Avoid_: URL parameter for these alone, query parameter (an HTTP request's rows), Embedded Data for a value in the link (an invite's Embedded Data is never in its link).

**External reference** — The caller's own ID for the occasion a survey invite is for, such as an order, a ticket or a visit. It names the occasion, not the person, and a survey has at most one invite per external reference: asking again with the same one returns the same invite unchanged, whatever else the second request carries. It stays on the invite: a response carries its invite's ID, never the external reference. _Avoid_: reference alone (see Survey import and export), invite reference (it reads as an ID Formbricks issues), external ID (it reads as a contact's user ID), idempotency key, transaction ID.

**Invite status** — Where a survey invite stands, one of six. When several apply, the first of Completed, Revoked, Expired, Started, Opened and Created is its status. **Created**: made, its survey not loaded by anyone yet. **Opened**: a browser loaded its survey at least once; from then on its Embedded Data can't change. A link preview or any other fetch of the link that doesn't run the page doesn't open it. **Started**: its response exists. **Completed**: its response is completed; this is final. **Expired**: its expiry passed before it was completed. **Revoked**: someone ended it; this is final. _Avoid_: sent, delivered, bounced (nothing is sent); pending, unopened; answered, finished, used; opened for an email that was opened.

**Revoke** — To end a survey invite on purpose: its link stops working at once, also for a respondent who is halfway through, and the invite and any response stay. It can't be undone, and a completed invite can't be revoked. It is not deleting the invite, which removes it and frees its external reference. _Avoid_: cancel, deactivate, disable, close, invalidate; restore, reactivate (there is no way back).

**Expiry** — The time after which a survey invite expires: its link no longer opens and no response can start, but a respondent who is already answering can finish. An invite expires by itself; ending one on purpose is Revoke. The expiry can be moved or removed until the invite is completed or revoked, so an expired invite can be answered again. _Avoid_: expiration date, valid until, deadline, TTL; "expire an invite" as something a person does.

## Workflows

**Workflow** — An automation in a workspace: one trigger followed by steps, kept as a draft, enabled, disabled or archived. Only an enabled workflow starts runs. _Avoid_: automation, flow (a flow is a survey's block flow).

**Trigger** — What starts a workflow's runs: Response completed, a call to its Webhook Secret URL, or a schedule. A workflow has exactly one. _Avoid_: event, start.

**Webhook trigger** — The trigger that starts a run when an outside system POSTs JSON to the workflow's Webhook Secret URL. _Avoid_: incoming webhook, API trigger, JSON event.

**Webhook Secret URL** — The secret address of a Webhook trigger, and its only credential: anyone holding it can start runs, so it is handled like an API key or a password. Regenerate replaces it and the old one stops working at once. _Avoid_: Webhook URL, endpoint, hook URL.

**Payload** — The JSON a Webhook trigger received to start a run. _Avoid_: event, body, request.

**Expected payload** — What a Webhook trigger's calling system sends to the Secret URL, set by an editor: typed, pasted, or a received call they chose to use. Its fields become the Variables the @ picker offers, a Test run sends it, and enabling requires it. Calls never change it. The editor asks for an _example payload_: one real call (or a pasted body) that becomes the expected payload once confirmed. _Avoid_: sample payload, test payload, captured event, schema.

**Last call** — The payload the most recent call to a Webhook Secret URL sent, with its time and IP. Shown in the editor so it can be reviewed and used as the expected payload; it never becomes one on its own. _Avoid_: sample.

**Schedule trigger** — The trigger that starts a run at the times its schedule sets, in the time zone chosen on it: **Every few minutes** (10, 15, 20 or 30), **Every hour** at a chosen minute, or **On days of the week at a time** (all seven days is daily). Its runs are scheduled runs. _Avoid_: cron, timer, recurring trigger, scheduled workflow, a bare "schedule" (a creative has a schedule, and a survey can be scheduled to publish).

**Firing** — One due time of a Schedule trigger. A firing starts one run or is skipped. _Avoid_: tick (the job that finds due firings, code only), occurrence, execution.

**Scheduled time** — The time a scheduled run was due, which a late run keeps. Its steps read it as a Variable, with that day's date. _Avoid_: run time, start time (when the run began), trigger time.

**Skipped firing** — A firing that started no run: the workflow's previous scheduled run had not finished, or Formbricks was not running at the time. It is listed with the workflow's runs, with the status Skipped, and is never billed. _Avoid_: missed run, canceled (a run that was stopped), dropped; a bare "skipped" outside the Runs view (a respondent skips a question).

**Step** — Anything after the trigger. Steps are grouped as Logic or Actions. _Avoid_: node (code and API only), block (a survey card), task.

**Logic step** — A step that decides or shapes data inside the run and has no effect outside it, such as If/else or Switch. _Avoid_: condition node, decision.

**Action** — A step with an effect outside the run, such as Send email or HTTP request. _Avoid_: task, connector.

**If/else** — A logic step that sends a run down its Then branch when its conditions hold, and down its Else branch otherwise.

**Switch** — A logic step that compares one Variable against 2 to 10 named cases and sends a run down the branch of the first case that matches, or down its Default branch when none does. Matching on more than one Variable is an If/else. _Avoid_: router, case statement, multi-branch.

**Branch** — One of the ways out of an If/else (Then or Else) or a Switch (one per case, plus Default). A run takes exactly one, and run detail shows the branch taken. _Avoid_: path, route, outcome (a response status).

**HTTP request** — The action that calls an outside URL with a method, headers and body, and passes the response to later steps. _Avoid_: API call, web service task, webhook action, outgoing webhook.

**Create survey invite** — The action that makes a survey invite and gives later steps its link, its ID, its contact's ID and whether this run made it, as Variables (Survey invite link, Survey invite ID, Formbricks contact ID, Contact email, Is contact found, Is new invite). It is the only step that makes a survey link, and it sends nothing: a later step delivers the link. A run never keeps the link, and a Test run makes no invite. _Avoid_: Create invite (reads like a member invite on the canvas), Create invite link, Create survey link, Generate link, Send invite, Send survey; Survey link chip (removed from Send email).

**Secret header** — A header of an HTTP request whose value is stored encrypted and never shown again; it can only be replaced. The value is bound to the host (origin) of the step's URL when it was set and is only ever sent there; a step moved to another host needs it entered again (ADR 0051). A duplicate keeps the header but not its value. _Avoid_: credential, token (as the general word).

**Variable** — A named value a run can use in later steps: part of the payload, a step's output, a response's answers, Embedded Data and Survey info, or a scheduled run's scheduled time, inserted with @. _Avoid_: field (a chart-query term), data reference.

**Survey info** — The built-in values of a response that are neither answers nor Embedded Data, such as its ID, language, source, country, device and timings, and the ID of the survey invite it came from. In Workflows the group also holds the ID of the response's contact and a link that opens the response in Formbricks. The @ picker lists them as one group, and a survey's own field with the same name takes the built-in value's place. _Avoid_: response metadata, meta, reserved fields (code only), system fields.

**Run** — One execution of a workflow from its trigger to its last step, tied to the version that was enabled when it started. The Runs view lists them as Runs, and Test runs separately. _Avoid_: execution, job, live run.

**Run time limit** — The longest one run may take, counted from when it first started: retries and a move to another server don't restart it, and time spent queued before the start doesn't count. A run over it fails. Outside Workflows, say "workflow run time limit". _Avoid_: workflow time limit (a workflow has none), timeout (an HTTP request has its own), deadline, max duration.

**Test run** — A run started from the editor with the expected payload, for a Response completed workflow against an existing response of its survey, or for a Schedule workflow with its next scheduled time. It sends no email, calls nothing outside, makes no survey invite, is listed under Test runs (apart from the workflow's other runs, marked with a flask) and is never billed. _Avoid_: dry run, simulation, preview.

**Test request** — One real call made by an HTTP request's "Send test request" button, so the author sees the real response. It is not a run. _Avoid_: ping, test call.

**Version** — The unchangeable copy of a workflow made each time it is enabled. _Avoid_: revision, snapshot.
