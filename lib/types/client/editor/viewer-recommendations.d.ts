/**
 * File-type → recommended viewer plugins for the unsupported-file pane.
 *
 * The catalog is the single source of truth (shell/plugins-viewers.ts): each
 * viewer entry declares the extensions it previews, so a new catalog addition
 * becomes recommendable without a second mapping table. Matching is by
 * lowercase filename suffix, which handles Windows backslashes, uppercase
 * extensions and compound suffixes such as `.pdb.gz` / `.sf.cif`.
 */
import type { PluginEntry } from '../shell/plugins-shared.ts';
/**
 * Recommended viewer catalog entries for one opened file path, in catalog
 * order. A path whose type no listed viewer handles returns an empty list.
 */
export declare function viewerRecommendationsFor(path: string, catalog?: readonly PluginEntry[]): readonly PluginEntry[];
