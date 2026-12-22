import type { z } from "zod";

type Issue = z.core.$ZodIssue;

// Custom messages and unknown-key lists can contain caller text. Do not expose it when
// surfacing a previously hidden branch, including in workflow validation logs.
function branchMessage(issue: Issue): string {
  if (issue.code === "custom") return "Invalid field value";
  if (issue.code === "unrecognized_keys") return "Unrecognized fields";
  return issue.message;
}

/**
 * Zod gives each union branch paths relative to the union. Prefer the branch that
 * got deepest into the value, then the one with fewer problems, then schema order.
 * Keep the original issue if no branch identifies a more specific field (including
 * an unknown discriminator, where Zod supplies no branches).
 */
export function expandUnionIssue(issue: Issue): Issue[] {
  if (issue.code !== "invalid_union") return [issue];

  let best: Issue[] = [];
  let depth = 0;
  for (const branch of issue.errors) {
    const issues = branch.flatMap(expandUnionIssue);
    const deepest = issues.reduce((max, child) => Math.max(max, child.path.length), 0);
    if (deepest > depth || (deepest === depth && issues.length < best.length)) {
      best = issues;
      depth = deepest;
    }
  }

  if (depth === 0) return [issue];
  return best.map((child) => ({
    ...child,
    path: [...issue.path, ...child.path],
    message: branchMessage(child),
  }));
}
