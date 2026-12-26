const ELEMENT_BASE_KEYS = new Set([
  "id",
  "type",
  "headline",
  "subheader",
  "imageUrl",
  "imageAltText",
  "videoUrl",
  "required",
  "isDraft",
  // ENG-6931: the element's show-if condition group.
  "showIf",
]);
// Everything but CTA can carry a question code (ENG-6778); a missing entry here would silently drop it.
const CODED_ELEMENT_BASE_KEYS = new Set([...ELEMENT_BASE_KEYS, "code"]);
export const ELEMENT_REQUIRED_KEYS = ["id", "type", "headline", "required"] as const;
const ALL_ELEMENT_EXTRA_KEYS = new Set([
  "allowMulti",
  "allowTypedSignature",
  "allowMultipleFiles",
  "allowedFileExtensions",
  "addressLine1",
  "addressLine2",
  "buttonExternal",
  "buttonUrl",
  "calHost",
  "calUserName",
  "charLimit",
  "choices",
  "city",
  "columns",
  "company",
  "country",
  "ctaButtonLabel",
  "displayType",
  "email",
  "fields",
  "firstName",
  "format",
  "html",
  "inputType",
  "insightsEnabled",
  "isColorCodingEnabled",
  "label",
  "lastName",
  "longAnswer",
  "lowerLabel",
  "maxSizeInMB",
  "optimizePhotos",
  "otherOptionPlaceholder",
  "phone",
  "placeholder",
  "rows",
  "shuffleOption",
  "state",
  "upperLabel",
  "validation",
  "zip",
]);
const ELEMENT_KEYS = new Set([...CODED_ELEMENT_BASE_KEYS, ...ALL_ELEMENT_EXTRA_KEYS]);
const ELEMENT_KEYS_BY_TYPE = {
  address: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "addressLine1",
    "addressLine2",
    "city",
    "state",
    "zip",
    "country",
    "validation",
  ]),
  cal: new Set([...CODED_ELEMENT_BASE_KEYS, "calUserName", "calHost"]),
  ces: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "scale",
    "range",
    "lowerLabel",
    "upperLabel",
    "isColorCodingEnabled",
  ]),
  consent: new Set([...CODED_ELEMENT_BASE_KEYS, "label", "validation"]),
  contactInfo: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "firstName",
    "lastName",
    "email",
    "phone",
    "company",
    "validation",
  ]),
  csat: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "scale",
    "range",
    "lowerLabel",
    "upperLabel",
    "isColorCodingEnabled",
  ]),
  cta: new Set([...ELEMENT_BASE_KEYS, "buttonExternal", "buttonUrl", "ctaButtonLabel"]),
  date: new Set([...CODED_ELEMENT_BASE_KEYS, "html", "format", "displayType", "validation"]),
  fileUpload: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "allowMultipleFiles",
    "maxSizeInMB",
    "optimizePhotos",
    "allowedFileExtensions",
    "validation",
  ]),
  formFields: new Set([...CODED_ELEMENT_BASE_KEYS, "fields"]),
  matrix: new Set([...CODED_ELEMENT_BASE_KEYS, "rows", "columns", "shuffleOption", "validation"]),
  // `rowsShownIf` (ENG-7264) is deliberately not listed: it is write-only and the fill in
  // `server-fill.ts` expands it before the schema sees the document. Listing it here would let a
  // Formbricks file update, which does not fill, store the key on a live matrix.
  multipleChoiceMulti: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "choices",
    "optionsCopiedFrom",
    "shuffleOption",
    "otherOptionPlaceholder",
    "validation",
    "displayType",
  ]),
  multipleChoiceSingle: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "choices",
    "optionsCopiedFrom",
    "shuffleOption",
    "otherOptionPlaceholder",
    "displayType",
  ]),
  nps: new Set([...CODED_ELEMENT_BASE_KEYS, "lowerLabel", "upperLabel", "isColorCodingEnabled"]),
  openText: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "placeholder",
    "longAnswer",
    "inputType",
    "insightsEnabled",
    "charLimit",
    "validation",
  ]),
  pictureSelection: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "allowMulti",
    "choices",
    "optionsCopiedFrom",
    "validation",
  ]),
  ranking: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "choices",
    "optionsCopiedFrom",
    "otherOptionPlaceholder",
    "shuffleOption",
    "validation",
  ]),
  signature: new Set([...CODED_ELEMENT_BASE_KEYS, "allowTypedSignature"]),
  rating: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "scale",
    "range",
    "lowerLabel",
    "upperLabel",
    "isColorCodingEnabled",
  ]),
} satisfies Record<string, Set<string>>;
type ElementTypeWithStrictKeys = keyof typeof ELEMENT_KEYS_BY_TYPE;

function isElementTypeWithStrictKeys(type: string): type is ElementTypeWithStrictKeys {
  return Object.hasOwn(ELEMENT_KEYS_BY_TYPE, type);
}

export function getAllowedElementKeys(type: unknown): ReadonlySet<string> {
  return typeof type === "string" && isElementTypeWithStrictKeys(type)
    ? ELEMENT_KEYS_BY_TYPE[type]
    : ELEMENT_KEYS;
}
