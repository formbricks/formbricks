import { z } from "zod";

/**
 * The reference roster check a v3 resource runs on its write bodies before generating them from the spec
 * (ENG-2861; "Adopting A Resource" in api-v3-schema-generation.mdx, step 4). A resource keeps a roster of
 * every field its write bodies accept, saying whether each names something that must belong to the caller
 * and where that is checked; its test holds the roster to the schemas by set equality through this module,
 * so a field the contract grows fails until it is classified.
 *
 * Paths: `.` for a property, `[]` for an array item, `{}` for a map value. A `subtree` entry covers every
 * field under it; an id-shaped field inside one still needs its own entry, so a reference can't hide.
 */

export type TV3ReferenceRosterEntry = { kind: string; resolvedAgainst: string; subtree?: true };

type TJsonSchema = {
  type?: string | string[];
  format?: string;
  properties?: Record<string, TJsonSchema>;
  items?: TJsonSchema;
  additionalProperties?: TJsonSchema | boolean;
  anyOf?: TJsonSchema[];
  oneOf?: TJsonSchema[];
  allOf?: TJsonSchema[];
};

/** Every field path a body schema accepts, with whether its value is id-shaped. */
const collectPaths = (schema: TJsonSchema, path = "", out = new Map<string, boolean>()) => {
  for (const branch of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) {
    collectPaths(branch, path, out);
  }
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    const next = path ? `${path}.${name}` : name;
    out.set(
      next,
      out.get(next) === true || property.format === "cuid2" || name.endsWith("Id") || name === "id"
    );
    collectPaths(property, next, out);
  }
  if (schema.items) {
    out.set(`${path}[]`, out.get(`${path}[]`) ?? false);
    collectPaths(schema.items, `${path}[]`, out);
  }
  if (typeof schema.additionalProperties === "object") {
    out.set(`${path}{}`, out.get(`${path}{}`) ?? false);
    collectPaths(schema.additionalProperties, `${path}{}`, out);
  }
  return out;
};

/** The field paths the given write bodies accept together, each with whether it is id-shaped. */
export const collectV3BodyFieldPaths = (schemas: readonly z.ZodType[]): Map<string, boolean> => {
  const paths = new Map<string, boolean>();
  for (const schema of schemas) {
    const jsonSchema = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as TJsonSchema;
    for (const [path, idShaped] of collectPaths(jsonSchema))
      paths.set(path, paths.get(path) === true || idShaped);
  }
  return paths;
};

/**
 * What is wrong with a roster: leaf fields no entry covers, entries naming a field the bodies no longer
 * have, and id-shaped fields covered only by a subtree. All three are empty for a complete roster.
 */
export const findV3ReferenceRosterGaps = (
  paths: ReadonlyMap<string, boolean>,
  roster: Readonly<Record<string, TV3ReferenceRosterEntry>>
): { unclassified: string[]; stale: string[]; hidden: string[] } => {
  const covering = (path: string): string | undefined => {
    if (roster[path]) return path;
    return Object.keys(roster)
      .filter((entry) => roster[entry].subtree && path.startsWith(entry))
      .sort((left, right) => right.length - left.length)[0];
  };
  const isLeaf = (path: string) =>
    ![...paths.keys()].some(
      (other) =>
        other.startsWith(`${path}.`) || other.startsWith(`${path}[]`) || other.startsWith(`${path}{}`)
    );

  return {
    unclassified: [...paths.keys()].filter((path) => isLeaf(path) && !covering(path)),
    stale: Object.keys(roster).filter((entry) => !paths.has(entry)),
    hidden: [...paths].filter(([path, idShaped]) => idShaped && !roster[path]).map(([path]) => path),
  };
};
