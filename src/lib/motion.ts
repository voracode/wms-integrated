import type { CSSProperties } from "react";

/**
 * Sets the delay of the `dash-rise` entrance animation (globals.css): the higher the index, the later the element
 * rises into place. Used for cards that appear one after another.
 */
export const rise = (index: number): CSSProperties => ({ "--i": index }) as CSSProperties;
