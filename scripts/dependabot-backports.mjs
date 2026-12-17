// Backport sub-tickets of the release-line gate: which backports are a package's, and create, hold,
// close or skip one for the deployed line. Split from dependabot-to-linear.mjs, which drives the sync.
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
  backportAlertRefs,
  backportDescription,
  backportLabelFor,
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

/**
 * Creates the package's backport sub-ticket for the line in the shape Hazel gives one at triage:
 * `Backport to [<repo> ]release/X.Y: <parent title>`, in Todo, size S, labelled `security` and the severity (and
 * `backport-X.Y` where the repository's shape sets it: formbricks/formbricks only), under a Dependabot
 * ticket of the package, listing the alerts it covers. Its priority is the parent's, which Hazel sets
 * from our own rating; the upstream severity stands in when the parent has none. One request, so a
 * failure leaves no half-created ticket. Without any Dependabot ticket (all archived) the package stands
 * in for the parent title, and the sub-ticket has no parent.
 */
async function createBackportTicket(linearKey, group, parent, ctx) {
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
  if (ctx.dryRun) {
    console.log(`would create backport ${title}${under} [priority ${priority}] (${where})`);
    return { id: null, identifier: "(new)", title, description: "", state: TODO, parent: parentRef };
  }
  const names = [shape.label ? backportLabelFor(group.branch) : null, "security"];
  names.push(severity[0].toUpperCase() + severity.slice(1));
  const { ids: labelIds, missing } = await findLabelIds(linearKey, names.filter(Boolean), ctx.labels);
  // The line's `backport-X.Y` is the backport's scope: without it, fail and retry next run.
  if (names[0] && missing.includes(names[0]))
    throw new Error(`${title}: label ${names[0]} is missing in Linear`);
  if (missing.length)
    console.log(`       ${title}: left out labels missing in Linear: ${missing.join(", ")}`);
  if (!parent)
    console.log(`warn   ${title}: no Dependabot ticket to hang it under; created without a parent`);
  const alertRefs = group.holds
    .map((held) => held.alert.number)
    .sort((a, b) => a - b)
    .map(ctx.refFor);
  const older = mergedOlderExposures(group.holds, ctx.releaseLine);
  const result = await createIssue(linearKey, {
    title,
    description: backportDescription(alert, hold, parent, { alertRefs, older, shape }),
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

/**
 * Brings one package's backport sub-ticket for the line in step with the branch, and records which
 * Dependabot tickets it holds open. The package's backports are found by line and alert among every
 * backport ticket (packageBackports), whatever state the parent is in:
 * - branch clean: an open sub-ticket is closed (its PR did not close it through `Fixes`);
 * - branch vulnerable, sub-ticket open: the held alerts' tickets stay open;
 * - branch vulnerable, the alerts were covered by a backport that is now closed (a person canceled it, or
 *   its PR closed it): no second one for them, and their tickets close, so a canceled backport cannot
 *   hold them open forever;
 * - otherwise one is created for the alerts no backport covered yet, under an open ticket when there is one.
 */
export async function syncBackport(linearKey, group, ctx) {
  const title = backportTitleFor(group.branch, group.pkg, ctx.shape.repoName);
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
  const hold = (holds, note) => holds.forEach(({ alert }) => ctx.held.set(ctx.refFor(alert.number), note));
  if (open) {
    hold(group.holds, `backport ${open.identifier}`);
    return;
  }
  const covered = new Map();
  for (const { ticket, covers } of found) {
    for (const ref of covers) covered.set(ref, ticket);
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
  const pending = { ...group, holds: uncovered };
  const created = await createBackportTicket(linearKey, pending, backportParent(pending, ctx), ctx);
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
