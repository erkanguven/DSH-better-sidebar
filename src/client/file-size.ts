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

/** The unit ladder, 1024-based (`KB`, not `kB`: UI copy, not SI). */
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/**
 * Format one byte count for the explorer's size column.
 *
 * @param bytes - the row's size in bytes (negative/invalid input clamps to `0 B`).
 * @returns the short label (`"999 B"`, `"1.5 KB"`, `"512 KB"`, `"1.2 GB"`).
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1000) return `${Math.round(bytes)} B`
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value)
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
  return `${text} ${UNITS[unit]}`
}

/**
 * The size cell's full label: the short number, prefixed with `≥` when the
 * host could only produce a lower bound (a directory walk that hit its budget
 * or encountered an unreadable child).
 *
 * @param size - the host-measured byte count.
 * @param approx - whether that number is a lower bound.
 * @returns the cell label, or undefined when there is no size to show.
 */
export function sizeLabel(size: number | undefined, approx: boolean | undefined): string | undefined {
  if (size === undefined) return undefined
  return approx === true ? `≥${formatFileSize(size)}` : formatFileSize(size)
}

/**
 * The exact byte count, for the row's tooltip: grouped with thin separators so
 * a long number stays readable (`1 234 567 bytes`).
 *
 * @param bytes - the row's size in bytes.
 * @returns the grouped count plus the unit word.
 */
export function exactFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 bytes'
  const grouped = Math.round(bytes).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return `${grouped} bytes`
}
