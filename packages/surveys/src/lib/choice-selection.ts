interface ChoiceOption {
  id: string;
  label: string;
}

const findDisplayChoice = (
  options: ChoiceOption[],
  selectedIds: string[],
  value: string,
  claimed: ReadonlySet<string>,
  collected?: string | null
) => {
  if (collected) return options.find((option) => option.id === collected);
  return (
    options.find(
      (option) => option.id === value && !selectedIds.includes(option.id) && !claimed.has(option.id)
    ) ??
    options.find(
      (option) => option.label === value && !selectedIds.includes(option.id) && !claimed.has(option.id)
    )
  );
};

/**
 * Resolve labels for display while keeping guesses separate from collected input. A legacy label
 * may render as Other after a rename, but reordering or toggling another option cannot turn that
 * guess into authoritative write-in identity.
 */
export const resolveChoiceSelection = (
  values: string[],
  options: ChoiceOption[],
  otherId?: string,
  collectedIds?: (string | null)[],
  legacyOtherSentinel = false
) => {
  const regular = options.filter((option) => option.id !== otherId);
  const selectedIds: string[] = [];
  const provenance = new Map<string, string | null>();
  const claimed = new Set(collectedIds?.filter((id): id is string => id !== null));
  let otherValue = "";
  let consumed = -1;

  values.forEach((value, index) => {
    if (index === consumed) return;
    const sentinel =
      legacyOtherSentinel &&
      collectedIds === undefined &&
      (value === "" || value === otherId) &&
      index + 1 < values.length;
    if (sentinel) consumed = index + 1;
    const collected = collectedIds?.[index];
    const regularChoice = sentinel
      ? undefined
      : findDisplayChoice(regular, selectedIds, value, claimed, collected);
    const mayUseOther =
      otherId !== undefined && (collected === otherId || (!collected && !claimed.has(otherId)));
    const id = regularChoice?.id ?? (mayUseOther ? otherId : undefined);
    if (id === undefined || selectedIds.includes(id)) return;
    selectedIds.push(id);
    provenance.set(id, collected ?? null);
    if (id === otherId) otherValue = sentinel ? values[index + 1] : value;
  });

  return { selectedIds, otherValue, provenance };
};

/** Existing guessed slots stay unknown; a new selection or a text-input event establishes identity. */
export const choiceIdsForSelection = (
  selection: ReturnType<typeof resolveChoiceSelection>,
  nextIds: string[],
  authoredId?: string
): (string | null)[] =>
  nextIds.map((id) => {
    if (id === authoredId || !selection.selectedIds.includes(id)) return id;
    return selection.provenance.get(id) ?? null;
  });
