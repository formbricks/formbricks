// The text of a backport sub-ticket, and the alerts read back from one. Split from release-line-gate.mjs,
// which decides whether a release line holds a package; this module only writes and reads the ticket.

// How one repository's backport sub-ticket is shaped. Only formbricks/formbricks speaks of the deployed
// image; every other repository is named (`repoName`) in the text.
/** @type {Readonly<{ repoName: string | null, deployedImage: boolean }>} */
export const PRODUCT_BACKPORT = Object.freeze({ repoName: null, deployedImage: true });

function olderLinesInfo(older) {
  if (older.length === 0) return null;
  const named = older.map(
    ({ branch, versions }) => `\`${branch}\` (${versions.map((v) => "`" + v + "`").join(", ")})`
  );
  return `- **Still in range on older supported lines (information only; no sub-ticket):** ${named.join(", ")}. A backport for those lines is the security owner's call.`;
}

// Older lines whose branch could not be read when the ticket was created: their status is unknown, and
// the ticket says so rather than reading as "not affected".
function unreadLinesInfo(unread) {
  if (unread.length === 0) return null;
  const named = unread.map((branch) => `\`${branch}\``).join(", ");
  return `- **Older supported lines not read when this ticket was created:** ${named}. Check their lockfiles by hand before deciding on a backport.`;
}

// Why the bump matters and how it ships: the deployed image for the product, the next release for an SDK.
function bumpReason(hold, shape) {
  if (shape.deployedImage) {
    return `Bump \`${hold.pkg}\` on \`${hold.branch}\`. Image scanners (AWS Inspector, Oneleet) count this at the upstream severity whatever our own rating is, and their SLA clock runs on the deployed image. This is a hygiene backport: release notes only, no Security Updates mail unless our rating calls for one.`;
  }
  return `Bump \`${hold.pkg}\` on \`${hold.branch}\`. The latest \`${shape.repoName ?? "repository"}\` release was built from this branch, and the next release from it resolves the vulnerable version until the bump lands.`;
}

function advisoryLine(alert, hold) {
  const vuln = alert.security_vulnerability ?? {};
  if (hold.ranges.length === 1) {
    const { range } = hold.ranges[0];
    const patched =
      range === vuln.vulnerable_version_range
        ? (vuln.first_patched_version?.identifier ?? hold.ranges[0].patched)
        : hold.ranges[0].patched;
    return `- **Advisory covers:** \`${range}\` (patched in ${patched})`;
  }
  const parts = hold.ranges.map(({ range, patched }) => `\`${range}\` (patched in ${patched})`);
  return `- **Advisory covers:** ${parts.join("; ")}`;
}

// A Dependabot alert reference: `#12` in formbricks/formbricks, `js#12` elsewhere (numbers repeat across
// repositories). Lowercase, as the repositories' short names are.
const ALERT_REF = /[a-z0-9-]*#\d+/g;

// The Dependabot alerts a backport ticket was created for, as references, read back from its description.
// The gate keys "a person already decided" on these, not on the ticket's parent: a closed backport must
// not stand in for a later advisory on the same package, and a backport without a parent is still
// decided. The title adds the alerts its parent names, `[Dependabot #N]`, `[Dependabot js#N]` or
// `[Dependabot #N, #M]`: the only link Hazel's backports have to the alerts, and one that survives the
// parent being archived.
export function backportAlertRefs({ title = "", description }) {
  const line = /Dependabot alerts:\*\*([^\n]*)/.exec(description ?? "")?.[1] ?? "";
  const titled = /\[Dependabot ([^\]]+)\]/.exec(title)?.[1] ?? "";
  return [...new Set(`${line} ${titled}`.match(ALERT_REF) ?? [])];
}

export function backportDescription(alert, hold, parent, options = {}) {
  const {
    alertRefs = [`#${alert.number}`],
    older = [],
    unread = [],
    shape = PRODUCT_BACKPORT,
    replaces = [],
  } = options;
  const vuln = alert.security_vulnerability ?? {};
  const versions = hold.versions.map((v) => "`" + v + "`").join(", ");
  const parentLink = parent?.identifier ? `[${parent.identifier}](${parent.url})` : "the Dependabot ticket";
  const intro = shape.repoName
    ? `Backport for ${parentLink} in the \`${shape.repoName}\` repository`
    : `Hygiene backport for ${parentLink}`;
  return [
    `${intro}: the Dependabot alert is fixed on \`main\`, but \`${hold.branch}\` (latest release ${hold.tag}) still resolves a vulnerable version.`,
    "",
    `- **Package:** \`${hold.pkg}\``,
    `- **Dependabot alerts:** ${alertRefs.join(", ")}`,
    `- **Still resolved on \`${hold.branch}\`:** ${versions}`,
    advisoryLine(alert, hold),
    `- **Upstream severity:** ${vuln.severity}`,
    olderLinesInfo(older),
    unreadLinesInfo(unread),
    replaces.length
      ? `- **Replaces:** ${replaces.join(", ")}, closed as Done while \`${hold.branch}\` still resolved a vulnerable version. To leave the line as it is, cancel this ticket rather than closing it as Done.`
      : null,
    "",
    bumpReason(hold, shape),
    "",
    `Open the backport PR with \`Fixes\` for this ticket. If \`${hold.branch}\` no longer resolves a vulnerable version and this ticket is still open, the next sync closes it; the Dependabot tickets it holds then close too.`,
  ]
    .filter((line) => line !== null)
    .join("\n");
}
