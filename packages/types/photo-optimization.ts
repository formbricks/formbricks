import type { TAllowedFileExtension } from "./storage";

/** Source selection and canonical storage formats share this policy across the renderer and API. */
export const PHOTO_SOURCE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "heic"] as const;
export const PHOTO_OUTPUT_EXTENSIONS = ["jpg", "png"] as const;
export const OPTIMIZED_PHOTO_SCOPE = "optimized-v1";

export const isPhotoFileName = (name: string): boolean => {
  const extension = name.split(".").pop()?.toLowerCase();
  return PHOTO_SOURCE_EXTENSIONS.some((allowed) => allowed === extension);
};

export const getPhotoOutputExtensions = (
  allowed?: readonly TAllowedFileExtension[]
): readonly TAllowedFileExtension[] => {
  if (!allowed?.length) return PHOTO_OUTPUT_EXTENSIONS;
  if (allowed.some((extension) => extension === "png" || extension === "webp" || extension === "heic")) {
    return PHOTO_OUTPUT_EXTENSIONS;
  }
  return allowed.some((extension) => extension === "jpg" || extension === "jpeg") ? ["jpg"] : [];
};

type PhotoElement = { id?: string; type?: string; optimizePhotos?: boolean };
type PhotoBlock = { elements?: PhotoElement[] };

/** Materialize legacy behaviour before changing identities (copies and file imports). */
export const preservePhotoOptimization = <T extends PhotoElement>(element: T): T =>
  element.type === "fileUpload" ? { ...element, optimizePhotos: element.optimizePhotos ?? false } : element;

/** Defaults belong to authoring boundaries, never to a schema used for reading old surveys. */
export const defaultNewPhotoOptimization = <T extends PhotoBlock>(
  blocks: T[],
  previous: PhotoBlock[] = []
): T[] => {
  const stored = new Map(
    previous.flatMap((block) => block.elements ?? []).map((element) => [element.id, element.type])
  );
  return blocks.map((block) => ({
    ...block,
    elements: block.elements?.map((element) =>
      element.type === "fileUpload" &&
      element.optimizePhotos === undefined &&
      stored.get(element.id) !== "fileUpload"
        ? { ...element, optimizePhotos: true }
        : element
    ),
  }));
};

/** Pre-parse boundary: leave malformed input intact for the owning strict schema to refuse. */
export const defaultPhotoOptimizationInput = <T>(input: T, previous: PhotoBlock[] = []): T => {
  if (typeof input !== "object" || input === null || !("blocks" in input) || !Array.isArray(input.blocks))
    return input;
  const blocks = input.blocks as unknown[];
  if (
    !blocks.every(
      (block) =>
        typeof block === "object" &&
        block !== null &&
        "elements" in block &&
        Array.isArray(block.elements) &&
        block.elements.every((element: unknown) => typeof element === "object" && element !== null)
    )
  )
    return input;
  return { ...input, blocks: defaultNewPhotoOptimization(blocks as PhotoBlock[], previous) };
};
