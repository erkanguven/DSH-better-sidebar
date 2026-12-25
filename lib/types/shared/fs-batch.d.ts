/**
 * Row bound of ONE `fs.trees` batch request.
 *
 * Shared by both halves so they cannot drift: the host refuses a larger batch
 * outright (`too many paths (max N)`), and the client splits the visible set on
 * the same number — a session whose persisted expansion set reaches the cap
 * used to blank its WHOLE file tree on every mount/refresh. Kept free of
 * runtime dependencies so the browser bundle pulls nothing in with it.
 */
export declare const FS_TREES_MAX_PATHS = 64;
/**
 * Folder-count bound of ONE `fs.sizes` request (the explorer's size column).
 *
 * Shared by both halves so they cannot drift, like {@link FS_TREES_MAX_PATHS}:
 * the host refuses a larger request outright and the client splits its visible
 * folder set within this bound.
 */
export declare const FS_SIZES_MAX_PATHS = 64;
/**
 * Host directory listing lifetime. A reconnect may have missed invalidations
 * during the outage, so its catch-up read must outlive a pre-reconnect entry.
 */
export declare const DIRECTORY_CACHE_TTL_MS = 1500;
