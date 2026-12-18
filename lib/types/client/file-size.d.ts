/**
 * The explorer's size column: how one row's byte count becomes the short label
 * that fits at the right edge of a 28px row.
 *
 * The label is three significant digits at most and one unit suffix, keeping
 * every label inside a fixed ~6ch slot so the column never jitters as the tree
 * scrolls:
 *
 * - `< 1000 B` stays an exact byte count (`999 B`, `0 B`).
 * - Past that, 1024-based units with ONE decimal below 10 (`1.5 KB`) and none
 *   from 10 up (`512 KB`).
 *
 * A missing size (unmeasured folder, broken link, row past probe cap) is NOT
 * zero: the caller renders an empty cell, never a fake `0 B`.
 */
/**
 * Format one byte count for the explorer's size column.
 *
 * @param bytes - the row's size in bytes (negative/invalid input clamps to `0 B`).
 * @returns the short label (`"999 B"`, `"1.5 KB"`, `"512 KB"`, `"1.2 GB"`).
 */
export declare function formatFileSize(bytes: number): string;
/**
 * The size cell's full label: the short number, prefixed with `≥` when the
 * host could only produce a lower bound (a directory walk that hit its budget
 * or encountered an unreadable child).
 *
 * @param size - the host-measured byte count.
 * @param approx - whether that number is a lower bound.
 * @returns the cell label, or undefined when there is no size to show.
 */
export declare function sizeLabel(size: number | undefined, approx: boolean | undefined): string | undefined;
/**
 * The exact byte count, for the row's tooltip: grouped with thin separators so
 * a long number stays readable (`1 234 567 bytes`).
 *
 * @param bytes - the row's size in bytes.
 * @returns the grouped count plus the unit word.
 */
export declare function exactFileSize(bytes: number): string;
