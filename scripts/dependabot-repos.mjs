// Repositories synced by the Dependabot-to-Linear job, their ticket prefixes and the ticket they file.
import { PRIORITY_BY_SEVERITY } from "./linear-issues.mjs";

// Older supported release lines the gate reads: still in range on them is named in the backport
// sub-ticket's text as information, never labelled or held. When a new minor ships, edit this list:
// add the newly deployed minor's predecessor and drop lines that left support (6.0 leaves 21 Dec 2026;
// 5.4 left 26 Nov 2026 and is not read).
const OLDER_SUPPORTED_LINES = ["release/6.1", "release/6.0"];

// The repositories this job syncs: every one that has Dependabot alerts, in one place.
//  - `bareTitlePrefix`: tickets are titled `[Dependabot #N]` (formbricks/formbricks, whose tickets predate
//    the other repositories); every other repository is `[Dependabot <name>#N]`.
//  - `releaseGate: { olderLines }`: the repository releases from `release/X.Y` branches whose root
//    pnpm-lock.yaml the gate can read with the automatic token, so it must be public; `olderLines` are the
//    older supported branches to name in the sub-ticket's text. Not gated: ee, hub and taxonomy release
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
    releaseGate: { olderLines: OLDER_SUPPORTED_LINES },
  },
  { repo: "formbricks/ee" },
  { repo: "formbricks/hub" },
  { repo: "formbricks/taxonomy" },
  { repo: "formbricks/gitops" },
  { repo: "formbricks/ios" },
  { repo: "formbricks/android" },
  { repo: "formbricks/flutter" },
  // An SDK: no deployed image, so the latest release line is the one that holds tickets; no older lines.
  { repo: "formbricks/js", releaseGate: { olderLines: [] } },
  { repo: "formbricks/react-native" },
];

// Repositories whose alerts the token cannot read yet (403/404). They log a warning and are counted as
// `pending`, not `failed`, so the daily run is not red while access is being granted. Empty by default:
// remove a repository from here once the token can read it, and add one only with a ticket for the grant.
const PENDING_ACCESS = new Set([]);

// The part of every title prefix of one repository before its number, for the Linear `startsWith` filter.
const ticketStemFor = (config) => `[Dependabot ${config.bareTitlePrefix ? "" : config.repo.split("/")[1]}#`;

// `[Dependabot #12]` for formbricks/formbricks, `[Dependabot ee#12]` for the rest. The closing `]` keeps
// #1 from matching #10.
function titlePrefixFor(config, number) {
  return `${ticketStemFor(config)}${number}]`;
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

export { OLDER_SUPPORTED_LINES, REPOSITORIES, PENDING_ACCESS, ticketStemFor, titlePrefixFor, buildIssue };
