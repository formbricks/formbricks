/**
 * Path compression for a map of links to a later node (ENG-7864).
 *
 * `links` maps a node to its parent/later candidate; `isRoot` says when a node ends the walk. Every
 * visited node is pointed straight at the root, so repeated walks over the same chain stay amortized
 * near-constant. `links.get(node)` must be defined whenever `isRoot(node)` is false.
 */
export const findRootWithCompression = <T>(links: Map<T, T>, start: T, isRoot: (node: T) => boolean): T => {
  let root = start;
  while (!isRoot(root)) root = links.get(root) as T;
  let node = start;
  while (node !== root) {
    const next = links.get(node) as T;
    links.set(node, root);
    node = next;
  }
  return root;
};
