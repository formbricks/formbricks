import { normalizeIngestedValue } from "@formbricks/types/embedded-data-ingest";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { indexFieldsByName, matchDeclaredField } from "@/app/api/v3/responses/lib/write-plan";
import { SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES } from "./limits";

export type TSurveyInviteEmbeddedValue = string | number | boolean;
export type TSurveyInviteEmbeddedData = Record<string, TSurveyInviteEmbeddedValue>;

const UTF8 = new TextEncoder();

const reservedReason = (name: string): string =>
  `'${name}' is auto-captured context, which the respondent's visit provides; an invite can't hold it.`;

/**
 * Why an invite can't hold this value for this field, or null. Beyond what the responses API refuses: a
 * locked field and a field the survey's logic computes, because an invite's value would never reach either.
 */
const refusalFor = (
  { field, link }: TLinkedEmbeddedField,
  name: string,
  value: TSurveyInviteEmbeddedValue | null,
  elementIds: ReadonlySet<string>
): string | null => {
  if (field.source === "reserved") return reservedReason(name);
  if (field.source === "computed")
    return `'${name}' is computed by the survey's logic, so an invite can't set it.`;
  if (field.locked) return `'${name}' is locked on this survey, so an invite can't set it.`;
  if (elementIds.has(link.storageKey)) {
    return `'${name}' is stored under an id a question already owns on this survey.`;
  }
  if (value !== null && normalizeIngestedValue(value, field.dataType) === undefined) {
    return `'${name}' can't be stored as an Embedded Data value.`;
  }
  return null;
};

/**
 * Check one invite's Embedded Data against the survey's fields and merge it over what is stored (spec 5.2,
 * "Embedded Data"). Matched by name the way the responses API matches `embeddedData`
 * (`matchDeclaredField`, case-insensitive, an ambiguous name refused), and a value is refused where the
 * responses API's ingest contract would drop it. Refused by name, beyond what the responses API refuses:
 * a locked field and a field the survey's logic computes, because an invite's value would never reach
 * either.
 *
 * Values are stored under the field's declared name, as the caller sent them. `null` removes a field
 * (update only). A stored value whose field was since removed from the survey is kept and never blocks:
 * only the names in `incoming` are checked. `path` prefixes every issue's name (`invites[3].embeddedData`).
 */
export const planSurveyInviteEmbeddedData = ({
  embeddedFields,
  elementIds,
  incoming,
  stored = {},
  path,
}: {
  embeddedFields: readonly TLinkedEmbeddedField[];
  elementIds: ReadonlySet<string>;
  incoming: Readonly<Record<string, TSurveyInviteEmbeddedValue | null>>;
  stored?: Readonly<TSurveyInviteEmbeddedData>;
  path: string;
}): { values: TSurveyInviteEmbeddedData; changedFields: string[]; issues: InvalidParam[] } => {
  const issues: InvalidParam[] = [];
  // Null-prototype: field names are caller text, and `__proto__` must land as a key, not on the prototype.
  const values = Object.assign(Object.create(null) as TSurveyInviteEmbeddedData, stored);
  const changedFields: string[] = [];
  const byName = indexFieldsByName(embeddedFields);
  const claimed = new Set<string>();

  for (const [name, value] of Object.entries(incoming)) {
    const issueName = `${path}.${name}`;
    const matched = matchDeclaredField(byName, name, reservedReason);
    if (!matched.ok) {
      issues.push({ ...matched.issue, name: issueName });
      continue;
    }

    const { field } = matched.linked;

    if (claimed.has(field.name)) {
      issues.push({
        name: issueName,
        reason: `'${name}' addresses the same Embedded Data field as another name in this payload.`,
        code: "duplicate_identifier",
      });
      continue;
    }
    claimed.add(field.name);

    const refusal = refusalFor(matched.linked, name, value, elementIds);
    if (refusal) {
      issues.push({ name: issueName, reason: refusal, code: "unsupported_field" });
      continue;
    }

    if (value === null) delete values[field.name];
    else values[field.name] = value;
    changedFields.push(field.name);
  }

  if (issues.length === 0) {
    const bytes = UTF8.encode(JSON.stringify(values)).length;
    if (bytes > SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES) {
      issues.push({
        name: path,
        reason: `An invite's Embedded Data is at most ${SURVEY_INVITE_EMBEDDED_DATA_MAX_BYTES} bytes as JSON; this is ${bytes}.`,
        code: "limit_exceeded",
      });
    }
  }

  return { values: { ...values }, changedFields, issues };
};
