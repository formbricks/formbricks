import type { Modifier } from "@dnd-kit/core";

/** dnd-kit modifier that keeps a dragged item on its column: it can move up and down, never sideways. */
export const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });
