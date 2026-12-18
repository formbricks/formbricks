import { createId } from "@paralleldrive/cuid2";
import { FORBIDDEN_IDS } from "@formbricks/types/surveys/validation";

const ELEMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ID_ATTEMPTS = 100;

/**
 * Names an id must never take, lowercased: every member of `Object.prototype` (`constructor`,
 * `__proto__`, `toString`, …) and `prototype`. The element id charset admits them and `FORBIDDEN_IDS`
 * does not list them, but an id becomes a key in maps all over the app — recall lookups, response data,
 * logic evaluation — and a plain-object lookup by one of these finds a function.
 */
export const OBJECT_MEMBER_NAMES: ReadonlySet<string> = new Set(
  [...Object.getOwnPropertyNames(Object.prototype), "prototype"].map((name) => name.toLowerCase())
);

/** Whether a name collides with an `Object.prototype` member, in any casing. */
export const isObjectMemberName = (name: string): boolean => OBJECT_MEMBER_NAMES.has(name.toLowerCase());

/**
 * The first of `stem<separator>2`, `stem<separator>3`, … that `isFree` accepts, the stem cut for each
 * candidate so that the candidate fits `maxLength` however wide the counter grows. Gives up with `null`
 * after `maxAttempts` candidates instead of looping: the caller's fallback decides what happens then.
 *
 * The candidates are pairwise distinct — the digits after the last separator are the counter, as long
 * as the separator holds no digit — so when `isFree` refuses a well-formed candidate only for being
 * taken, `maxAttempts` = the number of names taken + 1 always finds one.
 */
export function findFreeSuffixedName(
  stem: string,
  options: {
    separator: string;
    maxLength: number;
    maxAttempts: number;
    isFree: (candidate: string) => boolean;
  }
): string | null {
  const { separator, maxLength, maxAttempts, isFree } = options;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const suffix = `${separator}${attempt + 2}`;
    const candidate = `${stem.slice(0, Math.max(0, maxLength - suffix.length))}${suffix}`;
    if (isFree(candidate)) return candidate;
  }
  return null;
}

/**
 * Hands out element ids: random ones, as the editor gives a new question (ADR 0106), never the label a
 * file gives a question — that becomes its question code (`import-codes.ts`). Ids must be unique
 * case-insensitively across elements, hidden fields, endings and variables (v3 reference validation), so
 * the registry is seeded with the hidden field ids and the reserved ids in every casing, and a generated
 * id that meets one of them (or an `Object.prototype` member name) is drawn again.
 */
export class SurveyImportIdRegistry {
  private readonly taken = new Set<string>();

  constructor(
    reserved: readonly string[] = [],
    private readonly generate: () => string = createId
  ) {
    for (const id of [...FORBIDDEN_IDS, ...reserved]) this.taken.add(id.toLowerCase());
  }

  has(id: string): boolean {
    return this.taken.has(id.toLowerCase());
  }

  /** A fresh id no element, hidden field or reserved name has. */
  next(): string {
    // A collision of random ids is not expected; the bound only stops a broken generator from spinning.
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
      const id = this.generate();
      if (ELEMENT_ID_PATTERN.test(id) && !isObjectMemberName(id) && !this.has(id)) {
        this.taken.add(id.toLowerCase());
        return id;
      }
    }
    throw new Error("SurveyImportIdRegistry found no free element id");
  }
}
