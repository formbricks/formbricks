import type {
  TBaseFilter,
  TBaseFilters,
  TSegmentSurveyInteractionFilter,
  TSegmentSurveyInteractionFilterValue,
} from "@formbricks/types/segment";

// The survey ids inside a segment's survey-interaction filters, and keeping the ones a caller may not
// see out of what they read and in what they save (ENG-3282).

const isFilterGroup = (resource: TBaseFilter["resource"]): resource is TBaseFilters =>
  Array.isArray(resource);

/**
 * Read defensively: a survey's private segment can hold a half-built node, since draft saves skip filter
 * validation, and a node without a list of survey ids names no survey.
 */
const isSurveyInteraction = (
  resource: TBaseFilter["resource"]
): resource is TSegmentSurveyInteractionFilter =>
  !!resource &&
  !Array.isArray(resource) &&
  resource.root?.type === "surveyInteraction" &&
  Array.isArray((resource as Partial<TSegmentSurveyInteractionFilter>).value?.surveyIds);

/** Every survey id a segment's survey-interaction filters name, at any depth. */
export function collectSegmentFilterSurveyIds(filters: TBaseFilters): string[] {
  const ids: string[] = [];
  if (!Array.isArray(filters)) return ids;
  for (const filter of filters) {
    const resource = filter?.resource;
    if (isFilterGroup(resource)) ids.push(...collectSegmentFilterSurveyIds(resource));
    else if (isSurveyInteraction(resource)) ids.push(...resource.value.surveyIds);
  }
  return ids;
}

/**
 * The filter tree with every survey id the caller may not see taken out of its survey-interaction
 * filters (ENG-3282) — otherwise `filters` would leak the ids `surveys` already hides. The filter
 * itself stays, so the tree keeps its shape and the caller still sees that a rule exists.
 *
 * ENG-7539: with `countHidden`, a filter that lost ids says how many (`hiddenSurveyCount`), so the app
 * shows it as a locked rule. The public v3 read model has no such field and leaves it off.
 */
export function redactSegmentFilterSurveyIds(
  filters: TBaseFilters,
  visibleSurveyIds: ReadonlySet<string>,
  { countHidden = false }: { countHidden?: boolean } = {}
): TBaseFilters {
  if (!Array.isArray(filters)) return filters;
  return filters.map((filter) => {
    const resource = filter?.resource;
    if (isFilterGroup(resource)) {
      return {
        ...filter,
        resource: redactSegmentFilterSurveyIds(resource, visibleSurveyIds, { countHidden }),
      };
    }
    if (!isSurveyInteraction(resource)) return filter;
    const surveyIds = resource.value.surveyIds.filter((id) => visibleSurveyIds.has(id));
    const hiddenSurveyCount = resource.value.surveyIds.length - surveyIds.length;
    const value: TSegmentSurveyInteractionFilterValue = { ...resource.value, surveyIds };
    if (countHidden && hiddenSurveyCount > 0) value.hiddenSurveyCount = hiddenSurveyCount;
    return { ...filter, resource: { ...resource, value } };
  });
}

/**
 * ENG-7539: the tree without the read model's `hiddenSurveyCount`, for a write that stores what it was
 * sent unparsed (the survey draft save). Defensive, as drafts are not parsed.
 */
export function stripHiddenSurveyCounts<T>(filters: T): T {
  if (!Array.isArray(filters)) return filters;
  return filters.map((filter: unknown) => {
    if (!filter || typeof filter !== "object") return filter;
    const resource = (filter as TBaseFilter).resource;
    if (Array.isArray(resource)) return { ...filter, resource: stripHiddenSurveyCounts(resource) };
    const value = (resource as Partial<TSegmentSurveyInteractionFilter> | undefined)?.value;
    if (!value || typeof value !== "object" || !("hiddenSurveyCount" in value)) return filter;
    const { hiddenSurveyCount: _hidden, ...rest } = value as TSegmentSurveyInteractionFilterValue;
    return { ...filter, resource: { ...resource, value: rest } };
  }) as T;
}

type TSurveyInteractionTerms = {
  operator: string | undefined;
  scope: string | undefined;
  amount: number | undefined;
  unit: string | undefined;
};

const termsOf = (resource: TSegmentSurveyInteractionFilter): TSurveyInteractionTerms => ({
  operator: resource.qualifier?.operator,
  scope: resource.value?.surveyScope,
  amount: resource.value?.within?.amount,
  unit: resource.value?.within?.unit,
});

const sameTerms = (a: TSurveyInteractionTerms, b: TSurveyInteractionTerms): boolean =>
  a.operator === b.operator && a.scope === b.scope && a.amount === b.amount && a.unit === b.unit;

const sameIds = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
};

/** A filter's survey ids: `[]` when absent, `null` when not an array. */
const surveyIdsOf = (resource: TSegmentSurveyInteractionFilter): ReadonlyArray<string> | null => {
  const surveyIds: unknown = resource.value?.surveyIds;
  if (surveyIds === undefined) return [];
  return Array.isArray(surveyIds) ? (surveyIds as string[]) : null;
};

/** Every filter node of a tree, groups included, at any depth. Defensive: draft trees are not parsed. */
function* walkFilters(filters: unknown): Generator<TBaseFilter> {
  if (!Array.isArray(filters)) return;
  for (const filter of filters as TBaseFilter[]) {
    if (!filter || typeof filter !== "object") continue;
    yield filter;
    if (Array.isArray(filter.resource)) yield* walkFilters(filter.resource);
  }
}

const countFilterIds = (filters: TBaseFilters): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const filter of walkFilters(filters)) counts.set(filter.id, (counts.get(filter.id) ?? 0) + 1);
  return counts;
};

/** Whether `next` keeps the stored filter's terms and survey ids (see `findUnchangedSurveyFilterIds`). */
const carriesOver = (
  next: TSegmentSurveyInteractionFilter,
  stored: TSegmentSurveyInteractionFilter,
  visibleSurveyIds: ReadonlySet<string> | undefined
): boolean => {
  if (!sameTerms(termsOf(next), termsOf(stored))) return false;
  const storedIds = surveyIdsOf(stored);
  const nextIds = surveyIdsOf(next);
  // A malformed list on either side (drafts are not parsed) never counts as unchanged.
  if (!storedIds || !nextIds) return false;
  if (!visibleSurveyIds) return sameIds(nextIds, storedIds);
  // Only ids known to be hidden in the stored rule are left out, on both sides: a redacted rule sent back
  // drops them, and a client from before redaction may echo them. Any other id that differs (a visible
  // survey added or removed, or one whose visibility only the incoming tree knows) is a change.
  const storedHidden = new Set(storedIds.filter((surveyId) => !visibleSurveyIds.has(surveyId)));
  const withoutHidden = (ids: ReadonlyArray<string>) => ids.filter((surveyId) => !storedHidden.has(surveyId));
  return sameIds(withoutHidden(nextIds), withoutHidden(storedIds));
};

/**
 * ENG-6955: the ids of the survey-interaction filters of `incoming` that carry their stored survey ids
 * over unchanged. A filter is unchanged only if all of these hold:
 * - its id appears exactly once in `incoming` and exactly once in `stored`;
 * - the incoming node is a survey-interaction filter with the stored filter's operator, survey scope and
 *   `within` (a missing `within` only matches a missing one);
 * - its survey ids are unchanged: the same set as stored or, with `visibleSurveyIds`, the same set of ids
 *   the caller can see on both sides (an editor only ever holds those). Adding or removing a visible survey
 *   therefore counts as a change, so a hidden one cannot be isolated or recombined by editing around it.
 *
 * Anything else is a new rule, so a survey the caller cannot see may not ride along in it. The filter's
 * connector and position (including moving it into or out of a group) are intentionally not compared:
 * they are equivalent to editing its siblings, which a caller may always do (agreed rule).
 *
 * Which survey ids an edit adds (`getAddedSegmentSurveyIds`) is decided with it.
 */
export function findUnchangedSurveyFilterIds(
  incoming: TBaseFilters,
  stored: TBaseFilters,
  visibleSurveyIds?: ReadonlySet<string>
): Set<string> {
  return matchStoredSurveyFilters(incoming, stored, (next, resource) =>
    carriesOver(next, resource, visibleSurveyIds)
  );
}

/** The ids of the stored survey-interaction filters, unique in both trees, whose incoming node `matches`. */
function matchStoredSurveyFilters(
  incoming: TBaseFilters,
  stored: TBaseFilters,
  matches: (next: TSegmentSurveyInteractionFilter, stored: TSegmentSurveyInteractionFilter) => boolean
): Set<string> {
  const incomingCounts = countFilterIds(incoming);
  const storedCounts = countFilterIds(stored);
  const incomingLeaves = new Map<string, TSegmentSurveyInteractionFilter>();
  for (const { id, resource } of walkFilters(incoming)) {
    if (isSurveyInteraction(resource)) incomingLeaves.set(id, resource);
  }

  const matched = new Set<string>();
  for (const { id, resource } of walkFilters(stored)) {
    if (!isSurveyInteraction(resource)) continue;
    if (incomingCounts.get(id) !== 1 || storedCounts.get(id) !== 1) continue;
    const next = incomingLeaves.get(id);
    if (next && matches(next, resource)) matched.add(id);
  }
  return matched;
}

/**
 * The survey ids `incoming` names in `specific` survey-interaction filters that do not carry their stored
 * ids over unchanged (ENG-6955), filter by filter: a survey the stored tree also reads through a sibling
 * filter or a nested segment does not make an edited filter's id "old". Nested segments are not followed.
 */
export function collectChangedFilterSurveyIds(
  incoming: TBaseFilters,
  unchanged: ReadonlySet<string>
): string[] {
  const ids: string[] = [];
  for (const { id, resource } of walkFilters(incoming)) {
    if (!isSurveyInteraction(resource) || unchanged.has(id)) continue;
    if (resource.value?.surveyScope !== "specific" || !Array.isArray(resource.value.surveyIds)) continue;
    ids.push(...resource.value.surveyIds);
  }
  return ids;
}

/**
 * The ids of stored survey-interaction filters that hold a survey the caller cannot see and that the
 * incoming tree still has as a survey-interaction filter, but not carried over unchanged
 * (`findUnchangedSurveyFilterIds` with the caller's visible ids): its operator, survey scope, `within`
 * or visible survey ids changed, or it was duplicated. ENG-7539: such a rule is locked as a whole, so
 * restoring its hidden ids would let the caller reshape a rule around surveys they cannot see, and the
 * write is refused (ENG-6955). A filter that is gone, or became another type or a group, is a removal,
 * which a caller may always make: its hidden ids go with it.
 */
export function findBlockedHiddenFilterIds(
  incoming: TBaseFilters,
  stored: TBaseFilters,
  visibleSurveyIds: ReadonlySet<string>,
  unchanged: ReadonlySet<string> = findUnchangedSurveyFilterIds(incoming, stored, visibleSurveyIds)
): string[] {
  const incomingIds = new Set<string>();
  for (const { id, resource } of walkFilters(incoming)) {
    if (isSurveyInteraction(resource)) incomingIds.add(id);
  }
  const blocked: string[] = [];
  for (const { id, resource } of walkFilters(stored)) {
    if (!isSurveyInteraction(resource) || !incomingIds.has(id) || unchanged.has(id)) continue;
    if (resource.value.surveyIds.some((surveyId) => !visibleSurveyIds.has(surveyId))) blocked.push(id);
  }
  return blocked;
}

/**
 * The saved tree with the survey ids the caller could not see put back. The editor only ever held the
 * redacted tree, so a save would otherwise drop those ids: narrowing a positive rule, and widening a
 * negative one (`haveNotSeen`) to contacts who interacted with a survey the editor never saw. Ids go
 * back into the filter they came from, matched by filter id and only while that filter is carried over
 * unchanged (`findUnchangedSurveyFilterIds`, ENG-6955, ENG-7539), so the restored rule is the stored one;
 * a filter the caller removed takes its hidden ids with it.
 */
export function restoreHiddenSurveyIds(
  incoming: TBaseFilters,
  stored: TBaseFilters,
  visibleSurveyIds: ReadonlySet<string>,
  unchanged: ReadonlySet<string> = findUnchangedSurveyFilterIds(incoming, stored, visibleSurveyIds)
): TBaseFilters {
  const hiddenByFilterId = new Map<string, string[]>();
  const collectHidden = (filters: TBaseFilters) => {
    if (!Array.isArray(filters)) return;
    for (const filter of filters) {
      const resource = filter?.resource;
      if (isFilterGroup(resource)) collectHidden(resource);
      else if (isSurveyInteraction(resource)) {
        const hidden = resource.value.surveyIds.filter((id) => !visibleSurveyIds.has(id));
        if (hidden.length > 0) hiddenByFilterId.set(filter.id, hidden);
      }
    }
  };
  collectHidden(stored);
  if (hiddenByFilterId.size === 0) return incoming;

  const restore = (filters: TBaseFilters): TBaseFilters =>
    filters.map((filter) => {
      if (!filter || typeof filter !== "object") return filter;
      const { resource } = filter;
      if (isFilterGroup(resource)) return { ...filter, resource: restore(resource) };
      const hidden = unchanged.has(filter.id) ? hiddenByFilterId.get(filter.id) : undefined;
      if (!hidden || !isSurveyInteraction(resource)) return filter;
      const surveyIds = [...new Set([...resource.value.surveyIds, ...hidden])];
      return { ...filter, resource: { ...resource, value: { ...resource.value, surveyIds } } };
    });
  return restore(incoming);
}

/**
 * The ids an incoming survey-interaction rule names that its stored counterpart already named; none
 * without one. A rule scoped to any survey reads none of its ids, so one turned `specific` names them
 * all anew.
 */
const alreadyNamedSurveyIds = (
  incoming: TSegmentSurveyInteractionFilter,
  storedRule: TSegmentSurveyInteractionFilter | undefined
): Set<string> | undefined => {
  if (!storedRule) return undefined;
  const wakesDormantIds =
    incoming.value.surveyScope === "specific" && storedRule.value.surveyScope !== "specific";
  return wakesDormantIds ? undefined : new Set(storedRule.value.surveyIds);
};

/**
 * ENG-7539: the survey ids `incoming` stores in survey-interaction filters that the stored tree did not
 * name in the filter with the same id: a survey put into an existing rule, or a new rule naming one. Ids
 * of a rule scoped to any survey count too, so none lies dormant until the rule is switched to `specific`,
 * and a rule switched from any to `specific` names all its ids anew. A rule whose operator or `within`
 * changed keeps its surveys, so an administrator may still edit a rule that already names a survey. A
 * filter id that is not unique in both trees (the uniqueness `matchStoredSurveyFilters` asks) marks a new
 * rule, every survey of which counts as added, so reusing a stored rule's id can't carry a survey into a
 * copy of it. Read defensively: drafts are not parsed.
 */
export function collectAddedFilterSurveyIds(incoming: TBaseFilters, stored: TBaseFilters): string[] {
  const incomingCounts = countFilterIds(incoming);
  const storedCounts = countFilterIds(stored);
  const storedByFilterId = new Map<string, TSegmentSurveyInteractionFilter>();
  for (const { id, resource } of walkFilters(stored)) {
    if (isSurveyInteraction(resource)) storedByFilterId.set(id, resource);
  }
  const added = new Set<string>();
  for (const { id, resource } of walkFilters(incoming)) {
    if (!isSurveyInteraction(resource)) continue;
    const unique = incomingCounts.get(id) === 1 && storedCounts.get(id) === 1;
    const named = alreadyNamedSurveyIds(resource, unique ? storedByFilterId.get(id) : undefined);
    for (const surveyId of resource.value.surveyIds) {
      if (typeof surveyId === "string" && !named?.has(surveyId)) added.add(surveyId);
    }
  }
  return [...added];
}
