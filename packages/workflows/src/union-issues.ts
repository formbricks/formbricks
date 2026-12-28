import type { z } from "zod";

type Issue = z.core.$ZodIssue;
type Branch = { issues: Issue[]; depth: number; count: number; missing: number };

// A branch can carry caller text in a custom message or unknown-key list. Keep those
// out of newly exposed details, including the warning that logs workflow problems.
function branchIssue(issue: Issue, prefix: PropertyKey[]): Issue {
  const path = [...prefix, ...issue.path];
  if (issue.code === "custom") return { code: "custom", path, message: "Invalid field value" };
  if (issue.code === "unrecognized_keys") return { code: "custom", path, message: "Unrecognized fields" };
  return { ...issue, path };
}

// When paths tie, prefer the shape with fewer missing fields, then fewer
// problems overall. A remaining tie keeps schema order.
function betterBranch(candidate: Branch, best: Branch): boolean {
  if (candidate.depth !== best.depth) return candidate.depth > best.depth;
  if (candidate.missing !== best.missing) return candidate.missing < best.missing;
  return candidate.count < best.count;
}

function deepestBranch(issue: z.core.$ZodIssueInvalidUnion, limit: number): Branch | undefined {
  let best: Branch | undefined;
  for (const branch of issue.errors) {
    const candidate = collect(branch, limit);
    if (candidate.depth > 0 && (!best || betterBranch(candidate, best))) best = candidate;
  }
  return best;
}

// Zod strips input from finalized issues. For JSON, only an absent field can
// receive undefined. If the default wording changes we fall back to issue count.
function isMissingField(issue: Issue): boolean {
  return issue.code === "invalid_type" && issue.message.endsWith("received undefined");
}

// Score every issue, but only build paths that can fit in the response. Zod's branch
// paths are relative to the union, even when a branch contains another union.
function collect(issues: Issue[], limit: number): Branch {
  const result: Branch = { issues: [], depth: 0, count: 0, missing: 0 };
  for (const issue of issues) {
    const remaining = limit - result.issues.length;
    const branch = issue.code === "invalid_union" ? deepestBranch(issue, remaining) : undefined;
    result.depth = Math.max(result.depth, issue.path.length + (branch?.depth ?? 0));
    if (branch) {
      result.count += branch.count;
      result.missing += branch.missing;
      for (const child of branch.issues) result.issues.push(branchIssue(child, issue.path));
    } else {
      // No deeper field (e.g. an unknown discriminator) keeps its original issue.
      result.count++;
      result.missing += Number(isMissingField(issue));
      if (remaining > 0) result.issues.push(issue);
    }
  }
  return result;
}

/** Expand only the most specific variant of each union, within the v3 response budget. */
export function expandUnionIssues(issues: Issue[], limit: number, fallbackName: string): Issue[] {
  if (!issues.some((issue) => issue.code === "invalid_union")) return issues;

  const result = collect(issues, limit);
  if (result.count > limit) {
    result.issues[limit - 1] = {
      code: "custom",
      path: [fallbackName],
      message: `${result.count - limit + 1} further problems with this request were not reported; fix the ones above and retry`,
    };
  }
  return result.issues;
}
