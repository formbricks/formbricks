// Repositories synced by the Dependabot-to-Linear job, their ticket prefixes, the ticket they file, and
// reading their alerts from GitHub.
import { PRIORITY_BY_SEVERITY } from "./linear-issues.mjs";
import { FETCH_TIMEOUT_MS, GITHUB_API_ORIGIN } from "./release-line-gate.mjs";

// Older supported release lines the gate reads: still in range on them is named in the backport
// sub-ticket's text as information, never labelled or held. `supportedUntil` is the last day (UTC) the
// line gets fixes, from its changelog entry in docs/platform/changelog.mdx; null means no end is known.
// A line past its date is not read (supportedOlderLines), so the list never has to be edited on the day.
// When a new minor ships, add the newly deployed minor's predecessor (6.2 when 6.3 shipped, 16 Dec 2026).
const OLDER_SUPPORTED_LINES = [
  { branch: "release/6.2", supportedUntil: "2027-02-13" },
  { branch: "release/6.1", supportedUntil: "2027-01-19" },
  { branch: "release/6.0", supportedUntil: "2026-12-21" },
];

// The branches still in support on `now`'s UTC date: read up to and on the end date, not after.
function supportedOlderLines(lines, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  return lines
    .filter(({ supportedUntil }) => supportedUntil === null || today <= supportedUntil)
    .map(({ branch }) => branch);
}

// The repositories this job syncs: every one that has Dependabot alerts, in one place.
//  - `bareTitlePrefix`: tickets are titled `[Dependabot #N]` (formbricks/formbricks, whose tickets predate
//    the other repositories); every other repository is `[Dependabot <name>#N]`.
//  - `releaseGate: { olderLines, backportLabel, deployedImage }`: the repository releases from
//    `release/X.Y` branches whose root pnpm-lock.yaml the gate can read with the automatic token, so it must
//    be public; `olderLines` are the older supported lines to name in the sub-ticket's text.
//    `backportLabel` puts the `backport-X.Y` label on the sub-ticket: that label is the security backport
//    scope of formbricks/formbricks, so no other repository sets it. `deployedImage` says the branch
//    builds an image the scanners watch, which the sub-ticket's text then explains. Not gated: ee, hub and taxonomy release
//    from `main`; ios, android and flutter have a release branch for their latest tag but no root
//    pnpm-lock.yaml (Package.resolved, Gradle, pubspec.lock), where the gate would fail closed daily;
//    react-native fits the gate (release/3.3 has the lockfile) but is not enabled yet.
// Not synced, on purpose:
//  - formbricks/infra: Terraform bumps can be destructive, and Bhagya handles that repository's
//    Dependabot work by hand.
//  - formbricks/license-app: to be archived (ENG-7861).
const REPOSITORIES = [
  {
    repo: "formbricks/formbricks",
    bareTitlePrefix: true,
    releaseGate: { olderLines: OLDER_SUPPORTED_LINES, backportLabel: true, deployedImage: true },
  },
  { repo: "formbricks/ee" },
  { repo: "formbricks/hub" },
  { repo: "formbricks/taxonomy" },
  { repo: "formbricks/gitops" },
  { repo: "formbricks/ios" },
  { repo: "formbricks/android" },
  { repo: "formbricks/flutter" },
  // An SDK: no deployed image and no `backport-X.Y` label, so the latest release line is the one that
  // holds tickets, under a `Backport to js release/X.Y: <parent title>` sub-ticket; no older lines.
  { repo: "formbricks/js", releaseGate: { olderLines: [] } },
  { repo: "formbricks/react-native" },
];

// Repositories whose alerts the token cannot read yet (403/404). They log a warning and are counted as
// `pending`, not `failed`, so the daily run is not red while access is being granted. Empty by default:
// remove a repository from here once the token can read it, and add one only with a ticket for the grant.
const PENDING_ACCESS = new Set([]);

// The part of every title prefix of one repository before its number, for the Linear `startsWith` filter.
const shortName = (config) => config.repo.split("/")[1];

const ticketStemFor = (config) => `[Dependabot ${config.bareTitlePrefix ? "" : shortName(config)}#`;

// How the gate shapes this repository's backport sub-ticket (see PRODUCT_BACKPORT in backport-description).
function backportShapeFor(config) {
  return {
    repoName: config.bareTitlePrefix ? null : shortName(config),
    label: config.releaseGate?.backportLabel === true,
    deployedImage: config.releaseGate?.deployedImage === true,
  };
}

// An alert's reference, `#12` for formbricks/formbricks and `ee#12` for the rest: alert numbers repeat
// across repositories, so the gate keys backport coverage on this, not on the number.
const alertRefFor = (config, number) => `${config.bareTitlePrefix ? "" : shortName(config)}#${number}`;

// `[Dependabot #12]` for formbricks/formbricks, `[Dependabot ee#12]` for the rest. The closing `]` keeps
// #1 from matching #10.
function titlePrefixFor(config, number) {
  return `[Dependabot ${alertRefFor(config, number)}]`;
}

function buildIssue(alert, config) {
  const number = alert.number;
  const severity = alert.security_vulnerability?.severity ?? "medium";
  const priority = PRIORITY_BY_SEVERITY[severity] ?? 3;
  const pkg = alert.dependency?.package?.name ?? "unknown package";
  const ecosystem = alert.dependency?.package?.ecosystem ?? "";
  const ecosystemNote = ecosystem ? ` (${ecosystem})` : "";
  const advisory = alert.security_advisory ?? {};
  const vuln = alert.security_vulnerability ?? {};
  const summary = advisory.summary ?? "Security vulnerability";
  const ghsa = advisory.ghsa_id ?? "";
  const cve = advisory.cve_id ?? "";
  const patched = vuln.first_patched_version?.identifier ?? "no patched version yet";
  const range = vuln.vulnerable_version_range ?? "unknown";

  const titlePrefix = titlePrefixFor(config, number);
  const title = `${titlePrefix} ${pkg} — ${summary}`;

  const description = [
    `**Dependabot alert [${config.repo}#${number}](https://github.com/${config.repo}/security/dependabot/${number})**`,
    "",
    `- **Repository:** \`${config.repo}\``,
    `- **Package:** \`${pkg}\`${ecosystemNote}`,
    `- **Severity:** ${severity}`,
    ghsa ? `- **Advisory:** ${ghsa}` : null,
    cve ? `- **CVE:** ${cve}` : null,
    `- **Affected versions:** ${range}`,
    `- **Patched version:** ${patched}`,
    "",
    advisory.description ? advisory.description : null,
  ]
    .filter((line) => line !== null)
    .join("\n");

  return { titlePrefix, title, description, priority };
}

// The alerts endpoint uses cursor pagination; the next page is the `rel="next"` URL of the Link header.
function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

// 100 pages of 100 alerts; a Link header that keeps pointing on must not spin until the job times out.
const MAX_ALERT_PAGES = 100;

// Every alert (all states) in one paginated walk, partitioned in code, so both passes work off one snapshot.
async function fetchAllAlerts(repo, token) {
  const alerts = [];
  let url = `${GITHUB_API_ORIGIN}/repos/${repo}/dependabot/alerts?per_page=100`;
  for (let page = 0; url; page++) {
    if (page >= MAX_ALERT_PAGES)
      throw new Error(`${repo}: more than ${MAX_ALERT_PAGES} pages of alerts, stopping`);
    // The token goes only to api.github.com, even if a Link header says otherwise.
    if (!url.startsWith(`${GITHUB_API_ORIGIN}/`))
      throw new Error(`Refusing to follow a non-GitHub-API link for ${repo}`);
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "formbricks-dependabot-to-linear",
      },
    });
    if (!res.ok) {
      // The body is logged: whatever it echoes, the token never reaches the log.
      const body = (await res.text()).slice(0, 500).replaceAll(token, "***");
      throw Object.assign(
        new Error(`GitHub API ${res.status} fetching Dependabot alerts for ${repo}: ${body}`),
        { status: res.status }
      );
    }
    alerts.push(...(await res.json()));
    url = parseNextLink(res.headers.get("link"));
  }
  return alerts;
}

export {
  OLDER_SUPPORTED_LINES,
  REPOSITORIES,
  PENDING_ACCESS,
  supportedOlderLines,
  backportShapeFor,
  ticketStemFor,
  alertRefFor,
  titlePrefixFor,
  buildIssue,
  fetchAllAlerts,
};
