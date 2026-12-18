import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { loggableError } from "@/lib/utils/loggable-error";
import { getIsTopicLabelingEnabled } from "@/modules/ee/unify-feedback/topics-subtopics/lib/entitlement";
import { getActiveTaxonomyTree } from "@/modules/hub/service";
import type { TaxonomyNode } from "@/modules/hub/types";
import { isHubNotConfigured } from "@/modules/hub/utils";
import type { TDatasetTopics, TDatasetTopicsState } from "./field-catalog";
import { TOPIC_PATH_SEPARATOR } from "./topic-field-definitions";

export type TDatasetTopicsScope = { datasetId: string; organizationId: string };

/** How long a dataset's labels are reused. Renames and removals made in the app clear them at once. */
const TOPIC_LABELS_TTL_MS = 60_000;

/**
 * The label the taxonomy service gives the outlier cluster's leaf; Hub refuses any other. A renamed
 * outlier leaf keeps it as its `original_label`.
 */
const OUTLIER_LEAF_LABEL = "Uncategorized Feedback";

const isVisible = (node: TaxonomyNode): boolean => !node.removed_at;

const isOutlierLeaf = (node: TaxonomyNode): boolean =>
  node.node_type === "leaf" && (node.original_label ?? node.label) === OUTLIER_LEAF_LABEL;

/**
 * Whether a node can only hold outliers: the outlier's leaf, or a branch whose visible children all can.
 * Charts leave outliers out, so a branch the taxonomy service made only for them ("Uncategorized") never
 * has a record to show. A branch with no visible children is kept: Hub assigns records to any topic, one
 * made by hand with nothing below it included.
 */
const holdsOnlyOutliers = (node: TaxonomyNode): boolean => {
  if (node.node_type === "leaf") return isOutlierLeaf(node);
  const children = (node.children ?? []).filter(isVisible);
  return children.length > 0 && children.every(holdsOnlyOutliers);
};

const uniqueSorted = (labels: string[]): string[] => [...new Set(labels)].sort((a, b) => a.localeCompare(b));

/**
 * The labels of an active tree's level-1 (topic) and level-2 (subtopic) nodes, leaf or branch, as Hub's
 * `taxonomy_current_record_topics` view reads them: a record's topic is the level-1 node on its path and
 * its subtopic the level-2 one, whichever node the record is assigned to. Removed nodes and nodes that can
 * only hold outliers are left out. Subtopics are written "Topic › Subtopic", as Cube writes them.
 */
export const collectTopicLabels = (root: TaxonomyNode | null): TDatasetTopics => {
  const topics: string[] = [];
  const subtopics: string[] = [];
  for (const topic of (root?.children ?? []).filter(isVisible)) {
    if (holdsOnlyOutliers(topic)) continue;
    topics.push(topic.label);
    for (const subtopic of (topic.children ?? []).filter(isVisible)) {
      if (!holdsOnlyOutliers(subtopic)) {
        subtopics.push(`${topic.label}${TOPIC_PATH_SEPARATOR}${subtopic.label}`);
      }
    }
  }
  return { topics: uniqueSorted(topics), subtopics: uniqueSorted(subtopics) };
};

class TopicsUnavailableError extends Error {}

type TCachedTopicLabels = { active: true; labels: TDatasetTopics } | { active: false };

const loadTopicLabels = async (datasetId: string): Promise<TCachedTopicLabels> => {
  const { data, error } = await getActiveTaxonomyTree({ tenant_id: datasetId, scope_type: "directory" });
  if (error) {
    // 404: no active directory taxonomy. Hub not set up on this deployment: there cannot be one.
    if (error.status === 404 || isHubNotConfigured(error)) return { active: false };
    // Thrown rather than returned, so the failure is not cached.
    throw new TopicsUnavailableError();
  }
  return { active: true, labels: collectTopicLabels(data?.root ?? null) };
};

/**
 * A dataset's current topic labels, from its active directory taxonomy in Hub (ENG-6989). Checking the
 * caller's access to the dataset's directory is the caller's job; this adds the taxonomy entitlement, the
 * same gate as every other taxonomy read (`getIsTopicLabelingEnabled`).
 */
export const getDatasetTopics = async ({
  datasetId,
  organizationId,
}: TDatasetTopicsScope): Promise<TDatasetTopicsState> => {
  if (!(await getIsTopicLabelingEnabled(organizationId))) return { status: "forbidden" };
  try {
    const cached = await cache.withCache(
      () => loadTopicLabels(datasetId),
      createCacheKey.hub.directoryTopicLabels(datasetId),
      TOPIC_LABELS_TTL_MS
    );
    return cached.active ? { status: "active", labels: cached.labels } : { status: "inactive" };
  } catch (error) {
    if (error instanceof TopicsUnavailableError) return { status: "unavailable" };
    throw error;
  }
};

/**
 * Forgets a directory's cached labels, after a change to its taxonomy made through the app. Best-effort: a
 * failed clear is logged and only keeps the old labels for the rest of their 60 s.
 */
export const invalidateDatasetTopics = async (datasetId: string): Promise<void> => {
  const message = "Could not clear a directory's cached topic labels after a topic change";
  try {
    const result = await cache.del([createCacheKey.hub.directoryTopicLabels(datasetId)]);
    if (!result.ok) logger.warn({ datasetId }, message);
  } catch (error) {
    logger.warn({ err: loggableError(error), datasetId }, message);
  }
};
