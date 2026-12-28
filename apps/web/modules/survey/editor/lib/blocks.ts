import { createId } from "@paralleldrive/cuid2";
import { TFunction } from "i18next";
import { Result, err, ok } from "@formbricks/types/error-handlers";
import { TI18nString } from "@formbricks/types/i18n";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { collectDeclaredFieldNames } from "@formbricks/types/surveys/declared-field-guard";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { fillMissingCodes } from "@formbricks/types/surveys/fill-missing-codes";
import { TSurvey } from "@formbricks/types/surveys/types";
import { createI18nString } from "@/lib/i18n/utils";

// ============================================
// UTILITY FUNCTIONS
// ============================================

/**
 * Codes every question and answer option that has none yet (ENG-6782), so a survey in the editor is
 * never coded halfway. Existing codes are never touched: adding, moving or deleting a question does
 * not renumber the others.
 */
export const withFilledCodes = (survey: TSurvey): TSurvey => ({
  ...survey,
  blocks: fillMissingCodes(survey.blocks, collectDeclaredFieldNames(survey), survey),
});

/** A copy of an element with its question code dropped, so the next fill gives the copy its own. */
export const withoutQuestionCode = (element: TSurveyElement): TSurveyElement => {
  const { code: _code, ...rest } = element as TSurveyElement & { code?: string };
  if (rest.type !== TSurveyElementTypeEnum.FormFields) return rest;
  return { ...rest, fields: rest.fields.map(({ code: _fieldCode, ...field }) => field) };
};

/**
 * Checks if an element ID is unique across all blocks
 * @param elementId - The element ID to check
 * @param blocks - Array of all blocks in the survey
 * @returns true if the element ID is unique, false otherwise
 */
export const isElementIdUnique = (elementId: string, blocks: TSurveyBlock[]): boolean => {
  for (const block of blocks) {
    if (block.elements.some((e) => e.id === elementId)) {
      return false;
    }
  }
  return true;
};

/**
 * Find the location of an element within the survey blocks
 * @param survey - The survey object
 * @param elementId - The ID of the element to find
 * @returns Object containing blockId, blockIndex, elementIndex and the block
 */
export const findElementLocation = (
  survey: TSurvey,
  elementId: string
): { blockId: string | null; blockIndex: number; elementIndex: number; block: TSurveyBlock | null } => {
  const blocks = survey.blocks;

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex];
    const elementIndex = block.elements.findIndex((e) => e.id === elementId);
    if (elementIndex !== -1) {
      return { blockId: block.id, blockIndex, elementIndex, block };
    }
  }

  return { blockId: null, blockIndex: -1, elementIndex: -1, block: null };
};

// ============================================
// BLOCK OPERATIONS
// ============================================

/**
 * Max length of a creator-set block name, enforced in the editor input.
 * Deliberately not added to ZSurveyBlock: `name` is a shipped API field, and tightening it
 * would reject surveys whose existing (e.g. AI-generated) names are longer.
 */
export const BLOCK_NAME_MAX_LENGTH = 100;

/**
 * Matches the auto-generated block name pattern ("Block 1", "Block 2", ...)
 * Names seeded at block creation follow this shape; a name a creator typed does not.
 */
const AUTO_BLOCK_NAME_REGEX = /^Block \d+$/;

/**
 * Builds the auto-generated name for a block at a given position
 * @param index - Zero-based position of the block
 * @returns The auto-generated name, e.g. "Block 1"
 */
export const getAutoBlockName = (index: number): string => `Block ${index + 1}`;

/**
 * Checks whether a block name is one this app generated rather than one the creator typed.
 *
 * A blank name is deliberately NOT auto-generated: clearing the field is an edit in progress, and
 * treating it as auto would overwrite it with "Block N" the moment the list was reordered. An
 * empty name fails ZSurveyBlock's `name` min(1) at save time instead, which flags the block.
 * @param name - The block name to check
 * @returns true if the name was generated from the block's position
 */
export const isAutoBlockName = (name: string): boolean => AUTO_BLOCK_NAME_REGEX.test(name.trim());

/**
 * Resolves the label to display for a block: its own name, falling back to "Block N" from the
 * block's current position only when the name is blank.
 * @param block - The block to label
 * @param index - Zero-based position of the block in the survey
 * @param t - Translation function
 * @returns The label to render
 */
export const getBlockDisplayName = (block: TSurveyBlock, index: number, t: TFunction): string =>
  block.name.trim() || t("workspace.surveys.edit.block_n", { blockNumber: index + 1 });

/**
 * Renumbers only the blocks still carrying an auto-generated name, so their number keeps matching
 * their position after the list is reordered.
 *
 * This used to renumber every block unconditionally, which is why a name a creator typed never
 * survived an add, delete, duplicate or move. A name that is not auto-generated is now left alone.
 * @param blocks - Array of blocks to renumber
 * @returns Array of blocks with auto-generated names resequenced
 */
export const renumberAutoNamedBlocks = (blocks: TSurveyBlock[]): TSurveyBlock[] =>
  blocks.map((block, index) =>
    isAutoBlockName(block.name) ? { ...block, name: getAutoBlockName(index) } : block
  );

/**
 * Adds a new block to the survey. Always generates a new CUID for the block ID to prevent conflicts
 * @param survey - The survey to add the block to
 * @param block - Block data (without id, which is auto-generated)
 * @param index - Optional index to insert the block at (appends if not provided)
 * @returns Result with updated survey or Error
 */
export const addBlockWithoutFillingCodes = (
  t: TFunction,
  survey: TSurvey,
  block: Omit<Partial<TSurveyBlock>, "id">,
  index?: number
): Result<TSurvey> => {
  const updatedSurvey = { ...survey };
  const blocks = [...(survey.blocks || [])];

  const newBlock: TSurveyBlock = {
    ...block,
    id: createId(),
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- An empty name also gets the automatic block name.
    name: block.name || getAutoBlockName(index ?? blocks.length),
    elements: block.elements ?? [],
    buttonLabel: createI18nString(block.buttonLabel ?? t("templates.next"), []),
    backButtonLabel: createI18nString(block.backButtonLabel ?? t("templates.back"), []),
  };

  if (index === undefined) {
    blocks.push(newBlock);
  } else {
    if (index < 0 || index > blocks.length) {
      return err(new Error(`Invalid index ${index}. Must be between 0 and ${blocks.length}`));
    }

    blocks.splice(index, 0, newBlock);
  }

  updatedSurvey.blocks = renumberAutoNamedBlocks(blocks);
  return ok(updatedSurvey);
};

/** Editor additions get defaults immediately. A sheet fills them once all its question codes are known. */
export const addBlock = (...args: Parameters<typeof addBlockWithoutFillingCodes>): Result<TSurvey> => {
  const added = addBlockWithoutFillingCodes(...args);
  return added.ok ? ok(withFilledCodes(added.data)) : added;
};

/**
 * Updates an existing block with new attributes
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block to update
 * @param updatedAttributes - Partial block object with fields to update
 * @returns Result with updated survey or Error
 */
export const updateBlock = (
  survey: TSurvey,
  blockId: string,
  updatedAttributes: Omit<Partial<TSurveyBlock>, "id">
): Result<TSurvey> => {
  // id is not allowed from the types but this will also prevent the error during runtime
  if ("id" in updatedAttributes) {
    return err(new Error("Block ID cannot be updated"));
  }

  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  blocks[blockIndex] = {
    ...blocks[blockIndex],
    ...updatedAttributes,
  };

  return ok({
    ...survey,
    blocks,
  });
};

/**
 * Deletes a block from the survey
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block to delete
 * @returns Result with updated survey or Error
 */
export const deleteBlock = (survey: TSurvey, blockId: string): Result<TSurvey> => {
  // Prevent deleting the last block
  if (survey.blocks?.length === 1) {
    return err(new Error("Cannot delete the last block in the survey"));
  }

  const filteredBlocks = survey.blocks?.filter((b) => b.id !== blockId) || [];

  if (filteredBlocks.length === survey.blocks?.length) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  return ok({
    ...survey,
    blocks: renumberAutoNamedBlocks(filteredBlocks),
  });
};

/**
 * Duplicates a block with new IDs for the block and all elements
 * Note: Logic is cleared because it would reference old block/element IDs.
 * mapping old element IDs to new ones and updating jumpToBlock targets.
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block to duplicate
 * @returns Result with updated survey or Error
 */
export const duplicateBlock = (survey: TSurvey, blockId: string): Result<TSurvey> => {
  const blocks = survey.blocks || [];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  const blockToDuplicate = blocks[blockIndex];

  // Deep clone the block to avoid any reference issues
  const duplicatedBlock: TSurveyBlock = structuredClone(blockToDuplicate);

  // Assign new IDs
  duplicatedBlock.id = createId();
  // Name is carried over from the source block: a creator's title is worth keeping on the
  // copy, and an auto-generated one resolves to the duplicate's own position when displayed.

  // Generate new element IDs to avoid conflicts
  // The copies drop their question code so each takes the next unused one; answer codes stay.
  duplicatedBlock.elements = duplicatedBlock.elements.map((element) => ({
    ...withoutQuestionCode(element),
    id: createId(),
    isDraft: true,
  }));

  // Clear logic since it references old block/element IDs
  // In the future, we could map these references to the new IDs
  duplicatedBlock.logic = undefined;
  duplicatedBlock.logicFallback = undefined;

  const updatedBlocks = [...blocks];
  updatedBlocks.splice(blockIndex + 1, 0, duplicatedBlock);

  return ok(withFilledCodes({ ...survey, blocks: renumberAutoNamedBlocks(updatedBlocks) }));
};

/**
 * Moves a block up or down in the survey
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block to move
 * @param direction - Direction to move ("up" or "down")
 * @returns Result with updated survey (or unchanged if at boundary) or Error
 */
export const moveBlock = (survey: TSurvey, blockId: string, direction: "up" | "down"): Result<TSurvey> => {
  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  if (direction === "up" && blockIndex === 0) {
    return ok(survey); // Already at top
  }

  if (direction === "down" && blockIndex === blocks.length - 1) {
    return ok(survey); // Already at bottom
  }

  const targetIndex = direction === "up" ? blockIndex - 1 : blockIndex + 1;

  // Swap using destructuring assignment
  [blocks[blockIndex], blocks[targetIndex]] = [blocks[targetIndex], blocks[blockIndex]];

  return ok({
    ...survey,
    blocks: renumberAutoNamedBlocks(blocks),
  });
};

// ============================================
// ELEMENT OPERATIONS
// ============================================

/**
 * Adds an element to a block
 * Validates that the element ID is unique across all blocks
 * Sets isDraft: true on the element for ID editability
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block to add the element to
 * @param element - The element to add
 * @param index - Optional index to insert the element at (appends if not provided)
 * @returns Result with updated survey or Error
 */
export const addElementToBlock = (
  survey: TSurvey,
  blockId: string,
  element: TSurveyElement,
  index?: number
): Result<TSurvey> => {
  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  // Validate element ID is unique across all blocks (including the target block)
  if (!isElementIdUnique(element.id, blocks)) {
    return err(new Error(`Element ID "${element.id}" already exists`));
  }

  const block = { ...blocks[blockIndex] };
  const elements = [...block.elements];

  const elementWithDraft = { ...element, isDraft: true };

  if (index === undefined) {
    elements.push(elementWithDraft);
  } else {
    if (index < 0 || index > elements.length) {
      return err(new Error(`Invalid index ${index}. Must be between 0 and ${elements.length}`));
    }
    elements.splice(index, 0, elementWithDraft);
  }

  block.elements = elements;
  blocks[blockIndex] = block;

  return ok(withFilledCodes({ ...survey, blocks }));
};

/**
 * Updates an existing element in a block
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block containing the element
 * @param elementId - The ID of the element to update
 * @param updatedAttributes - Partial element object with fields to update
 * @returns Result with updated survey or Error
 */
export const updateElementInBlock = (
  survey: TSurvey,
  blockId: string,
  elementId: string,
  updatedAttributes: Partial<TSurveyElement>
): Result<TSurvey> => {
  // Question IDs are read-only (ENG-3885): responses are stored under them, and links and the API use them.
  if (updatedAttributes.id !== undefined && updatedAttributes.id !== elementId) {
    return err(new Error("Element ID cannot be updated"));
  }

  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  const block = { ...blocks[blockIndex] };
  const elements = [...block.elements];
  const elementIndex = elements.findIndex((e) => e.id === elementId);

  if (elementIndex === -1) {
    return err(new Error(`Element with ID "${elementId}" not found in block "${blockId}"`));
  }

  elements[elementIndex] = {
    ...elements[elementIndex],
    ...updatedAttributes,
  } as TSurveyElement;

  block.elements = elements;
  blocks[blockIndex] = block;

  return ok(withFilledCodes({ ...survey, blocks }));
};

/**
 * Deletes an element from a block
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block containing the element
 * @param elementId - The ID of the element to delete
 * @returns Result with updated survey or Error
 */
export const deleteElementFromBlock = (
  survey: TSurvey,
  blockId: string,
  elementId: string
): Result<TSurvey> => {
  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  const block = { ...blocks[blockIndex] };
  const originalLength = block.elements.length;
  block.elements = block.elements.filter((e) => e.id !== elementId);

  if (block.elements.length === originalLength) {
    return err(new Error(`Element with ID "${elementId}" not found in block "${blockId}"`));
  }

  blocks[blockIndex] = block;

  return ok({
    ...survey,
    blocks,
  });
};

/**
 * Duplicates an element within a block
 * Generates a new element ID with CUID
 * Sets isDraft: true on the duplicated element
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block containing the element
 * @param elementId - The ID of the element to duplicate
 * @returns Result with updated survey or Error
 */
export const duplicateElementInBlock = (
  survey: TSurvey,
  blockId: string,
  elementId: string
): Result<TSurvey> => {
  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  const block = { ...blocks[blockIndex] };
  const elements = [...block.elements];
  const elementIndex = elements.findIndex((e) => e.id === elementId);

  if (elementIndex === -1) {
    return err(new Error(`Element with ID "${elementId}" not found in block "${blockId}"`));
  }

  const elementToDuplicate = elements[elementIndex];

  // Deep clone the element to avoid any reference issues
  const duplicatedElement: TSurveyElement = withoutQuestionCode(structuredClone(elementToDuplicate));
  duplicatedElement.id = createId();
  duplicatedElement.isDraft = true;

  elements.splice(elementIndex + 1, 0, duplicatedElement);
  block.elements = elements;
  blocks[blockIndex] = block;

  return ok(withFilledCodes({ ...survey, blocks }));
};

/**
 * Moves an element up or down within a block
 * @param survey - The survey containing the block
 * @param blockId - The CUID of the block containing the element
 * @param elementId - The ID of the element to move
 * @param direction - Direction to move ("up" or "down")
 * @returns Result with updated survey (or unchanged if at boundary) or Error
 */
export const moveElementInBlock = (
  survey: TSurvey,
  blockId: string,
  elementId: string,
  direction: "up" | "down"
): Result<TSurvey> => {
  const blocks = [...(survey.blocks || [])];
  const blockIndex = blocks.findIndex((b) => b.id === blockId);

  if (blockIndex === -1) {
    return err(new Error(`Block with ID "${blockId}" not found`));
  }

  const block = { ...blocks[blockIndex] };
  const elements = [...block.elements];
  const elementIndex = elements.findIndex((e) => e.id === elementId);

  if (elementIndex === -1) {
    return err(new Error(`Element with ID "${elementId}" not found in block "${blockId}"`));
  }

  if (direction === "up" && elementIndex === 0) {
    return ok(survey); // Already at top
  }

  if (direction === "down" && elementIndex === elements.length - 1) {
    return ok(survey); // Already at bottom
  }

  const targetIndex = direction === "up" ? elementIndex - 1 : elementIndex + 1;

  // Swap using destructuring assignment
  [elements[elementIndex], elements[targetIndex]] = [elements[targetIndex], elements[elementIndex]];

  block.elements = elements;
  blocks[blockIndex] = block;

  return ok({
    ...survey,
    blocks,
  });
};

/**
 * Copies `labelValue` into every block (except `skipBlockIndex`) whose `labelKey` is missing or blank
 * in `languageCode`. Returns the same survey when no block needs it.
 */
export const fillEmptyBlockButtonLabels = (
  survey: TSurvey,
  labelKey: "buttonLabel" | "backButtonLabel",
  labelValue: TI18nString,
  skipBlockIndex: number,
  languageCode: string
): TSurvey => {
  let changed = false;
  const blocks = survey.blocks.map((block, index) => {
    if (index === skipBlockIndex) return block;
    const currentLabel = block[labelKey];
    if (currentLabel && currentLabel[languageCode]?.trim() !== "") return block;
    changed = true;
    return { ...block, [labelKey]: labelValue };
  });
  return changed ? { ...survey, blocks } : survey;
};
