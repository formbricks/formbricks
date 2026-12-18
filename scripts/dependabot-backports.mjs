// Backport sub-tickets of the release-line gate: which backports are a package's, and create, hold,
// close or skip one for the deployed line. Split from dependabot-to-linear.mjs, which drives the sync.
import { backportAlertRefs, backportDescription } from "./backport-description.mjs";
import { titlePrefixFor } from "./dependabot-repos.mjs";
import {
  LINEAR_TODO_STATE_ID,
  PRIORITY_BY_SEVERITY,
  createIssue,
  findLabelIds,
  resolveDoneStateId,
  setIssueState,
} from "./linear-issues.mjs";
import {
  backportTitleFor,
  isBackportFor,
  isClosedState,
  mergedHold,
  mergedOlderExposures,
} from "./release-line-gate.mjs";

// The backport goes under the most severe held alert's open Dependabot ticket, or under a closed one when
// all of them are closed. A closed ticket is not reopened: the sub-ticket carries the work.
function backportParent(group, ctx) {
  const parents = group.holds.map(({ alert }) => ctx.tickets.get(ctx.refFor(alert.number))).filter(Boolean);
  return parents.find((ticket) => !isClosedState(ticket.state)) ?? parents[0] ?? null;
}

const TODO = { name: "Todo", type: "unstarted" };
const NEEDS_HUMAN = "Needs Human";

// Whether a Dependabot ticket carries `Needs Human`. Labels that were not read fail, never read as "no".
function hasNeedsHuman(ticket) {
  const labels = ticket.labels?.nodes;
  if (!Array.isArray(labels)) throw new Error(`${ticket.identifier}: its labels were not read`);
  return labels.some(({ name }) => name === NEEDS_HUMAN);
}

/**
 * Creates the package's backport sub-ticket for the line in the shape Hazel gives one at triage:
 * `Backport to [<repo> ]release/X.Y: <parent title>`, in Todo, size S, labelled `security` and the
 * severity, under a Dependabot ticket of the package, listing the alerts it covers. Its priority is the
 * parent's, which Hazel sets from our own rating; the upstream severity stands in when the parent has
 * none. One request, so a failure leaves no half-created ticket. Without any Dependabot ticket (all archived) the package stands
 * in for the parent title, and the sub-ticket has no parent.
 */
async function createBackportTicket(linearKey, group, parent, ctx, { needsHuman, replaces }) {
  const { alert } = group.holds[0];
  const hold = mergedHold(group.holds);
  const { shape } = ctx;
  const title = backportTitleFor(group.branch, parent?.title ?? group.pkg, shape.repoName);
  const where = `${group.pkg} ${hold.versions.join(", ")} on ${group.branch}`;
  const under = parent ? ` under ${parent.identifier}` : "";
  const parentRef = parent ? { id: parent.id } : null;
  const severity = alert.security_vulnerability.severity;
  // Linear reports "no priority" as 0, so `||` and not `??`.
  const priority = parent?.priority || (PRIORITY_BY_SEVERITY[severity] ?? 3);
  // The line is the title's, not a label's: no per-release label to create or retire each minor.
  // `Needs Human`, when the caller asks for it, keeps the factory off a High or Critical backport: without
  // it, fail and retry. `security` and the severity are left out when missing. A read, so a dry run checks
  // them too.
  const required = needsHuman ? [NEEDS_HUMAN] : [];
  const names = [...required, "security", severity[0].toUpperCase() + severity.slice(1)];
  const { ids: labelIds, missing } = await findLabelIds(linearKey, names, ctx.labels);
  const missingRequired = required.filter((name) => missing.includes(name));
  if (missingRequired.length)
    throw new Error(`${title}: label ${missingRequired.join(", ")} is missing in Linear`);
  if (ctx.dryRun) {
    console.log(`would create backport ${title}${under} [priority ${priority}] (${where})`);
    return { id: null, identifier: "(new)", title, description: "", state: TODO, parent: parentRef };
  }
  if (missing.length)
    console.log(`       ${title}: left out labels missing in Linear: ${missing.join(", ")}`);
  if (!parent)
    console.log(`warn   ${title}: no Dependabot ticket to hang it under; created without a parent`);
  const alertRefs = group.holds
    .map((held) => held.alert.number)
    .sort((a, b) => a - b)
    .map(ctx.refFor);
  const older = mergedOlderExposures(group.holds, ctx.releaseLine);
  const unread = ctx.releaseLine.olderUnread ?? [];
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, parent, { alertRefs, older, unread, shape, replaces }),
    priority,
    stateId: LINEAR_TODO_STATE_ID,
    labelIds,
    parentId: parent?.id,
  });
  console.log(`backport ${result.identifier} ${result.url}${under} (${where})`);
  return { ...result, title, description: "", state: TODO, parent: parentRef };
}

async function closeTicket(linearKey, ticket, ctx, why) {
  if (ctx.dryRun) {
    console.log(`would close ${ticket.identifier} (${why})`);
    return;
  }
  ctx.doneState.id ??= await resolveDoneStateId(linearKey);
  const result = await setIssueState(linearKey, ticket.id, ctx.doneState.id);
  console.log(`close  ${result.identifier} (${why}) ${result.url}`);
}

// The package's backports for the line, whoever opened them: Hazel at triage, a person, or this sync. A
// backport covers the alerts it lists and the alert of its parent; it is the package's when it covers one
// of the package's alerts. The line is read from the title, as the factory's backport lane reads it.
function packageBackports(group, ctx) {
  const parentAlert = new Map(
    [...ctx.tickets].filter(([, ticket]) => ticket).map(([ref, ticket]) => [ticket.id, ref])
  );
  const groupAlerts = new Set(group.alerts);
  return ctx.backports
    .filter((ticket) => isBackportFor(ticket, group.branch, ctx.shape.repoName))
    .map((ticket) => {
      const parentRef = parentAlert.get(ticket.parent?.id);
      const covers = new Set(backportAlertRefs(ticket));
      if (parentRef !== undefined) covers.add(parentRef);
      return { ticket, covers };
    })
    .filter(({ covers }) => [...covers].some((ref) => groupAlerts.has(ref)));
}

// The line is clean for every alert of the package this run checked. An open backport is closed only when
// each alert it covers was checked clean this run, in any package (`ctx.checkedClean`): one it covers that
// was not (reopened on GitHub, dismissed, outside the gate, or still vulnerable) may still need the work,
// so the backport stays open, with a warning on the run, for a person to close.
async function closeCleanBackports(linearKey, openFound, group, ctx) {
  for (const { ticket, covers } of openFound) {
    const unchecked = [...covers].filter((ref) => !ctx.checkedClean.has(ref));
    if (unchecked.length > 0) {
      console.log(
        `::warning::${ticket.identifier} kept open: ${group.branch} is clean for ${group.pkg}, but it also covers ${unchecked.join(", ")}, not checked clean this run. Close it by hand if that needs no backport.`
      );
      continue;
    }
    await closeTicket(linearKey, ticket, ctx, `backport; ${group.branch} is clean`);
    ticket.state = { name: "Done", type: "completed" };
    ctx.counts.backportsClosed += 1;
  }
}

/**
 * Brings one package's backport sub-ticket for the line in step with the branch, and records which
 * Dependabot tickets it holds open. The package's backports are found by line and alert among every
 * backport ticket (packageBackports), whatever state the parent is in:
 * - branch clean: an open sub-ticket is closed (its PR did not close it through `Fixes`), unless it
 *   also covers an alert this run did not check;
 * - branch vulnerable, sub-ticket open: the held alerts' tickets stay open;
 * - branch vulnerable, the alerts were covered by a backport a person canceled: no second one for them,
 *   and their tickets close, so a canceled backport cannot hold them open forever;
 * - branch vulnerable, the alerts' backport is Done: its fix did not reach the line, so a new one is created;
 * - a ticket of the alerts still in Triage: held, and created once Hazel has rated it, so hers and ours
 *   never both exist;
 * - otherwise one is created for the alerts no backport covered yet, under an open ticket when there is one.
 */
export async function syncBackport(linearKey, group, ctx) {
  const title = backportTitleFor(group.branch, group.pkg, ctx.shape.repoName);
  const found = packageBackports(group, ctx);
  const openFound = found.filter(({ ticket }) => !isClosedState(ticket.state));
  if (group.holds.length === 0) {
    await closeCleanBackports(linearKey, openFound, group, ctx);
    return;
  }
  const hold = (holds, note) => holds.forEach(({ alert }) => ctx.held.set(ctx.refFor(alert.number), note));
  if (openFound.length > 0) {
    const { ticket: open, covers } = openFound[0];
    const unlisted = group.holds
      .map(({ alert }) => ctx.refFor(alert.number))
      .filter((ref) => !covers.has(ref));
    // One open backport per package and line carries the bump; if its fix misses an alert it does not
    // list, that alert gets its own backport once this one closes.
    if (unlisted.length > 0)
      console.log(`::warning::${open.identifier} holds ${unlisted.join(", ")} too, which it does not list`);
    hold(group.holds, `backport ${open.identifier}`);
    return;
  }
  // Only a cancel is a person's decision to leave the line as it is. A Done backport claimed a fix the
  // lockfile does not show, so its alerts are not covered.
  const heldRefs = new Set(group.holds.map(({ alert }) => ctx.refFor(alert.number)));
  const covered = new Map();
  const done = [];
  for (const { ticket, covers } of found) {
    if (ticket.state?.type !== "completed") {
      for (const ref of covers) covered.set(ref, ticket);
    } else if ([...covers].some((ref) => heldRefs.has(ref))) {
      done.push(ticket.identifier);
      console.log(`warn   ${ticket.identifier} is Done but ${group.branch} still resolves ${group.pkg}`);
    }
  }
  const isCovered = ({ alert }) => covered.has(ctx.refFor(alert.number));
  for (const { alert } of group.holds.filter(isCovered)) {
    const decided = covered.get(ctx.refFor(alert.number));
    console.log(
      `skip   ${title} for ${titlePrefixFor(ctx.config, alert.number)}: ${decided.identifier} is ${decided.state.name}, so no second backport (${group.branch} still resolves it)`
    );
  }
  const uncovered = group.holds.filter((held) => !isCovered(held));
  if (uncovered.length === 0) return;
  // Hazel rates every ticket in Triage and may open her own backport: wait for all of them. The backport
  // needs a human when any of its tickets does, or when no ticket is left to have been rated.
  const pendingTickets = uncovered
    .map(({ alert }) => ctx.tickets.get(ctx.refFor(alert.number)))
    .filter(Boolean);
  const inTriage = pendingTickets.find((ticket) => ticket.state?.type === "triage");
  if (inTriage) {
    hold(uncovered, `${inTriage.identifier} is in Triage; the backport follows its rating`);
    return;
  }
  const needsHuman = pendingTickets.length === 0 || pendingTickets.some(hasNeedsHuman);
  const pending = { ...group, holds: uncovered };
  const parent = backportParent(pending, ctx);
  const created = await createBackportTicket(linearKey, pending, parent, ctx, { needsHuman, replaces: done });
  ctx.backports.push(created);
  ctx.counts.backportsOpened += 1;
  hold(uncovered, `backport ${created.identifier}`);
}

// A Dependabot ticket stays open while any backport sub-ticket under it is open, on any line: one opened
// for a line that is no longer the latest is not read by the gate any more, so a person closes it.
export function openBackportNote(ticket, backports) {
  const child = backports.find(
    (backport) => backport.parent?.id === ticket.id && !isClosedState(backport.state)
  );
  return child ? `backport ${child.identifier} is still open` : null;
}
