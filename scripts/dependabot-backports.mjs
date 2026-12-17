// Backport sub-tickets of the release-line gate: find a package's backports for the line, and create,
// hold, close or skip one. Driven by reconcileResolved in dependabot-to-linear.mjs.
import {
  LINEAR_TODO_STATE_ID,
  PRIORITY_BY_SEVERITY,
  createIssue,
  findLabelIds,
  resolveDoneStateId,
  setIssueState,
} from "./linear-issues.mjs";
import {
  backportAlertNumbers,
  backportDescription,
  backportLabelFor,
  backportTitleFor,
  isBackportFor,
  isClosedState,
  mergedHold,
} from "./release-line-gate.mjs";

// The backport goes under the most severe held alert's open Dependabot ticket, or under a closed one when
// all of them are closed. A closed ticket is not reopened: the sub-ticket carries the work.
function backportParent(group, tickets) {
  const parents = group.holds.map(({ alert }) => tickets.get(alert.number)).filter(Boolean);
  return parents.find((ticket) => !isClosedState(ticket.state)) ?? parents[0] ?? null;
}

const TODO = { name: "Todo", type: "unstarted" };
const NEEDS_HUMAN = "Needs Human";

/**
 * Creates the package's backport sub-ticket for the line in the shape Hazel gives one at triage:
 * `Backport to release/X.Y: <parent title>`, in Todo, size S, labelled `backport-X.Y`, `security` and the
 * severity, under a Dependabot ticket of the package, and listing the alerts it covers. Its priority is the
 * parent's, which Hazel sets from our own rating; the upstream severity stands in when the parent has none. One request, so a
 * failure leaves no half-created ticket; the next run finds a created one under its parent and never
 * creates a second. Without any Dependabot ticket (all archived) the package stands in for the parent
 * title, and the sub-ticket has no parent.
 */
async function createBackportTicket(linearKey, group, parent, ctx) {
  const { alert } = group.holds[0];
  const hold = mergedHold(group.holds);
  const title = backportTitleFor(group.branch, parent?.title ?? group.pkg);
  const where = `${group.pkg} ${hold.versions.join(", ")} on ${group.branch}`;
  const under = parent ? ` under ${parent.identifier}` : "";
  const parentRef = parent ? { id: parent.id } : null;
  const severity = alert.security_vulnerability.severity;
  // Linear reports "no priority" as 0, so `||` and not `??`.
  const priority = parent?.priority || (PRIORITY_BY_SEVERITY[severity] ?? 3);
  // Hazel's labels: the line's `backport-X.Y` (the backport's scope) and the parent's `Needs Human`, which
  // keeps the factory off a High or Critical backport; without either, fail and retry. Then `security` and
  // the severity, left out when missing. A read, so a dry run checks them too.
  const required = [backportLabelFor(group.branch)];
  if (parent?.labels?.nodes?.some(({ name }) => name === NEEDS_HUMAN)) required.push(NEEDS_HUMAN);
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
  const alertNumbers = group.holds.map((held) => held.alert.number).sort((a, b) => a - b);
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, parent, alertNumbers),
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
    [...ctx.tickets].filter(([, ticket]) => ticket).map(([number, ticket]) => [ticket.id, number])
  );
  const groupAlerts = new Set(group.alerts);
  return ctx.backports
    .filter((ticket) => isBackportFor(ticket, group.branch))
    .map((ticket) => {
      const parentNumber = parentAlert.get(ticket.parent?.id);
      const covers = new Set(backportAlertNumbers(ticket));
      if (parentNumber !== undefined) covers.add(parentNumber);
      return { ticket, covers };
    })
    .filter(({ covers }) => [...covers].some((number) => groupAlerts.has(number)));
}

/**
 * Brings one package's backport sub-ticket for the line in step with the branch, and records which
 * Dependabot tickets it holds open. The package's backports are found by line and parent among every
 * backport ticket (packageBackports), whatever state the parent is in:
 * - branch clean: an open sub-ticket is closed (its PR did not close it through `Fixes`);
 * - branch vulnerable, sub-ticket open: the held alerts' tickets stay open;
 * - branch vulnerable, the alerts were covered by a backport a person canceled: no second one for them,
 *   and their tickets close, so a canceled backport cannot hold them open forever;
 * - branch vulnerable, the alerts' backport is Done: its fix did not reach the line, so a new one is created;
 * - parent still in Triage: held, and created once Hazel has rated it, so hers and ours never both exist;
 * - otherwise one is created for the alerts no backport covered yet, under an open ticket when there is one.
 */
export async function syncBackport(linearKey, group, ctx) {
  const title = backportTitleFor(group.branch, group.pkg);
  const found = packageBackports(group, ctx);
  const openOnes = found.filter(({ ticket }) => !isClosedState(ticket.state)).map(({ ticket }) => ticket);
  const open = openOnes[0];
  if (group.holds.length === 0) {
    for (const ticket of openOnes) {
      await closeTicket(linearKey, ticket, ctx, `backport; ${group.branch} is clean`);
      ticket.state = { name: "Done", type: "completed" };
      ctx.counts.backportsClosed += 1;
    }
    return;
  }
  const hold = (holds, note) => holds.forEach(({ alert }) => ctx.held.set(alert.number, note));
  if (open) {
    hold(group.holds, `backport ${open.identifier}`);
    return;
  }
  // Only a cancel is a person's decision to leave the line as it is. A Done backport claimed a fix the
  // lockfile does not show, so its alerts are not covered.
  const covered = new Map();
  for (const { ticket, covers } of found) {
    if (ticket.state?.type === "completed") {
      console.log(
        `warn   ${ticket.identifier} is Done but ${group.branch} still resolves ${group.pkg} ${mergedHold(group.holds).versions.join(", ")}`
      );
      continue;
    }
    for (const number of covers) covered.set(number, ticket);
  }
  const uncovered = group.holds.filter(({ alert }) => !covered.has(alert.number));
  for (const { alert } of group.holds.filter(({ alert: held }) => covered.has(held.number))) {
    const decided = covered.get(alert.number);
    console.log(
      `skip   ${title} for [Dependabot #${alert.number}]: ${decided.identifier} is ${decided.state.name}, so no second backport (${group.branch} still resolves it)`
    );
  }
  if (uncovered.length === 0) return;
  if (uncovered.some(({ alert }) => !ctx.tickets.has(alert.number))) {
    hold(uncovered, "a ticket lookup failed; the backport is created next run");
    return;
  }
  const pending = { ...group, holds: uncovered };
  const parent = backportParent(pending, ctx.tickets);
  if (parent?.state?.type === "triage") {
    hold(uncovered, `${parent.identifier} is in Triage; the backport follows its rating`);
    return;
  }
  const created = await createBackportTicket(linearKey, pending, parent, ctx);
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
