import type { Dir, Dirent } from 'node:fs'
import type { ExcludeMatcher } from './exclude-patterns.ts'
/**
 * Single-level directory listing for the sidebar explorer.
 *
 * The hot path here IS the explorer's latency budget, so the implementation is
 * deliberately allocation-shy: one `readdir(withFileTypes)` call (no
 * `opendir` stream), rows built only for the capped slice, paths composed by
 * string concatenation, and a hand-rolled case-insensitive sort (see
 * {@link compareEntries} — `localeCompare` alone costs ~15ms/10k rows, ~40x
 * the whole listing budget). A short TTL cache ({@link DIRECTORY_CACHE_TTL_MS})
 * absorbs the repeat listings a tree view makes on every re-render.
 *
 * Row semantics are unchanged: directories first, case-insensitive name order
 * with a deterministic tie-break, POSIX-hidden entries flagged for dimming,
 * symlinks stat'ed once so a link to a directory expands like a directory and
 * a dangling one is flagged broken. Directory rows additionally get one
 * bounded read of their own level to mark singleton-dir chains (`compact`)
 * for the explorer's breadcrumb folding.
 */
import { lstat, opendir, readdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path'
import { DIRECTORY_CACHE_TTL_MS } from '../../shared/fs-batch.ts'
import { SidebarError } from '../wire.ts'

/** One explorer row. */
export interface SidebarFsEntry {
  name: string
  path: string
  isDir: boolean
  hidden: boolean
  /** Whether the row is a symlink; `isDir` then describes the link's target. */
  isSymlink: boolean
  /** For symlinks: the target is missing or unreadable (stat failed). */
  broken: boolean
  /**
   * The row's byte size, present only when the caller asked for it
   * (`withSize`) AND the probe could answer. Directories carry no size on the
   * listing itself (their recursive totals arrive through `fs.sizes`), and
   * neither do broken symlinks, rows past {@link SIZE_PROBE_MAX}, or files
   * whose `lstat` failed.
   */
  size?: number
  /**
   * Set when {@link size} is a LOWER BOUND rather than an exact sum: a
   * directory whose walk hit its node/depth/time budget or an unreadable child.
   */
  sizeApprox?: boolean
  /**
   * Directory rows only: the contents are EXACTLY one child — the explorer
   * folds such singleton chains into one breadcrumb row (VSCode's "compact
   * folders"). The terminal link (sole child is a FILE) is marked too, so
   * the row label never shifts when the chain expands. Symlink children
   * never qualify: a self-referential link would otherwise fold forever.
   */
  compact?: boolean
}

/** One listed level. */
export interface SidebarFsListing {
  path: string
  entries: SidebarFsEntry[]
  truncated: boolean
}

/**
 * Directory-first, case-insensitive name ordering (VSCode explorer order).
 *
 * `toLowerCase()` + code-point comparison instead of `localeCompare`: measured
 * at ~0.35ms/10k rows against ~14.6ms for the collator, and the tie-break on
 * the ORIGINAL name keeps the order total and deterministic for names that
 * only differ in case (`A` before `a`).
 */
export function compareEntries(a: SidebarFsEntry, b: SidebarFsEntry): number {
  if (a.isDir !== b.isDir) {
    return a.isDir
      ? -1
      : 1
  }
  const la = a.name.toLowerCase()
  const lb = b.name.toLowerCase()
  if (la !== lb) {
    return la < lb
      ? -1
      : 1
  }
  if (a.name === b.name)
    return 0
  return a.name < b.name
    ? -1
    : 1
}

/** How many symlink target stats run in flight during one level listing. */
const SYMLINK_PROBE_CONCURRENCY = 32

/**
 * How long one listed level stays valid. Short on purpose: it absorbs the
 * re-listing a re-render (or a burst of tree opens) causes without hiding
 * changes for perceptibly long, and every writer invalidates it explicitly
 * anyway (see {@link invalidateDirectoryCache}).
 */
export { DIRECTORY_CACHE_TTL_MS }

/**
 * The level cache, keyed by `"<absoluteDir>\0<cap>\0<excludeKey>"`.
 *
 * Keyed by ABSOLUTE PATH, not by session: a listing is a pure function of the
 * path plus the cap AND the exclude pattern set, and its rows already carry
 * absolute paths, so sharing an entry between two sessions that read the same
 * directory is correct (and desirable — one directory read serves both).
 * Nothing session-scoped is stored, so no session's data can leak into
 * another's listing.
 *
 * The exclude set is part of the key, never ambient host state: a listing
 * filtered by one pattern list must never be served to a request carrying
 * another (the user's edit must show up on the next read, and the pattern list
 * travels WITH the request — see {@link ExcludeMatcher.key}).
 */
const directoryCache = new Map<string, { at: number, listing: SidebarFsListing }>()

/**
 * Cache key of one level read. The size flag is part of the key: a listing
 * without `size` must never be served to a caller that asked for sizes (and
 * the sized listing costs one `lstat` per file row, so it must not be forced
 * on callers that never display it).
 */
function cacheKey(path: string, maxEntries: number, exclude?: ExcludeMatcher, withSize = false): string {
  return `${path}\0${maxEntries}\0${exclude?.key ?? ''}\0${withSize ? 'size' : ''}`
}

/**
 * Drop the cached level(s) for one directory (and, when called with no
 * argument, everything). Writers call this after any mutation: `fs.write`,
 * `fs.rename`, `fs.remove`, `fs.mkdir`, the upload route and the fs-watch
 * notifier all funnel here, so a stale level is never served past the write
 * that changed it.
 * @param path - absolute (or session-relative) directory to invalidate; absent
 *  clears the whole cache.
 */
export function invalidateDirectoryCache(path?: string): void {
  // A write/rename/delete also changes every ancestor's folder sum, so the
  // directory-size cache drops the whole affected chain here.
  invalidateDirectorySizeCache(path)
  if (path === undefined) {
    directoryCache.clear()
    return
  }
  const target = resolve(path)
  const prefix = `${target}\0`
  for (const key of directoryCache.keys()) {
    if (key.startsWith(prefix))
      directoryCache.delete(key)
  }
}

/** Max entries tracked in the TTL cache before the oldest are evicted. */
const DIRECTORY_CACHE_MAX = 512

/** Read one level through the cache when it is fresh. */
async function listDirectoryCached(path: string, maxEntries: number, exclude?: ExcludeMatcher, gate?: ProbeGate, withSize = false): Promise<SidebarFsListing> {
  const key = cacheKey(path, maxEntries, exclude, withSize)
  const now = Date.now()
  const hit = directoryCache.get(key)
  // A cached level runs no filesystem probe at all, so it never spends budget.
  if (hit !== undefined && now - hit.at < DIRECTORY_CACHE_TTL_MS)
    return hit.listing
  const listing = await readDirectory(path, maxEntries, exclude, gate, withSize)
  // Bounded: a deep walk of many directories must not grow this map without
  // limit (entries are tiny, but an unbounded map in a long-lived host is a
  // leak). Map iteration order is insertion order, so the first key is oldest.
  if (directoryCache.size >= DIRECTORY_CACHE_MAX) {
    const oldest = directoryCache.keys().next().value
    if (oldest !== undefined)
      directoryCache.delete(oldest)
  }
  directoryCache.set(key, { at: now, listing })
  return listing
}

/**
 * List one directory level (cached for {@link DIRECTORY_CACHE_TTL_MS}).
 * @param path - absolute directory path.
 * @param maxEntries - row bound of one level (extra rows flag `truncated`).
 * @param exclude - compiled exclude-pattern probe (the explorerExclude pref):
 *  matched entries are dropped from the listing AND the singleton fold probe,
 *  so they never render nor block a breadcrumb fold.
 * @param gate - optional shared probe budget; a batch listing many levels
 *  passes ONE gate ({@link createProbeGate}) so the per-level probe bounds do
 *  not multiply. Cache hits never touch it.
 * @param withSize - fill each FILE row's `size` (one `lstat`/`stat` per row,
 *  bounded by {@link SIZE_PROBE_MAX}); absent/false leaves every row unsized.
 * @returns the sorted listing.
 * @throws {SidebarError} fs-error when the level is unreadable or not a directory.
 */
export async function listDirectory(path: string, maxEntries = 1000, exclude?: ExcludeMatcher, gate?: ProbeGate, withSize = false): Promise<SidebarFsListing> {
  return await listDirectoryCached(path, maxEntries, exclude, gate, withSize)
}

/** Read one level straight from the filesystem (the cache's slow path). */
async function readDirectory(path: string, maxEntries: number, exclude?: ExcludeMatcher, gate?: ProbeGate, withSize = false): Promise<SidebarFsListing> {
  let dirents
  try {
    // One syscall batch instead of an `opendir` stream: `readdir` with types is
    // roughly half the wall time of `for await (const dirent of await opendir())`
    // and gives the same Dirent objects.
    dirents = await readdir(path, { withFileTypes: true })
  }
  catch (error) {
    throw new SidebarError('fs-error', `cannot list "${path}": ${messageOf(error)}`, 400)
  }
  const prefix = path.endsWith(sep)
    ? path
    : `${path}${sep}`
  // The user's exclude list removes matched rows entirely (VS Code's
  // files.exclude semantics) — BEFORE the cap, so an excluded entry never
  // consumes a row of the level's budget, and the same compiled matcher
  // filters the singleton fold probe below.
  const visible = exclude === undefined
    ? dirents
    : dirents.filter(dirent => !exclude(`${prefix}${dirent.name}`, dirent.name))
  const truncated = visible.length > maxEntries
  // Build rows ONLY for the rows that survive the cap: composing a row costs
  // ~0.3µs (path concat + three flags), so an uncapped 10k level would spend
  // ~3ms on rows nobody will see.
  const kept = truncated
    ? visible.slice(0, maxEntries)
    : visible
  const rows: SidebarFsEntry[] = new Array(kept.length)
  for (let index = 0; index < kept.length; index += 1) {
    const dirent = kept[index]!
    // String concat over `path.join`: ~10x faster on 10k rows, and the
    // separator stays platform-correct (`sep`).
    rows[index] = {
      name: dirent.name,
      path: `${prefix}${dirent.name}`,
      isDir: dirent.isDirectory(),
      isSymlink: dirent.isSymbolicLink(),
      broken: false,
      hidden: dirent.name.startsWith('.'),
    }
  }
  // Probe symlink targets AFTER the read, with bounded concurrency: a
  // symlink-heavy level (UNC/network targets) would otherwise serialize up to
  // maxEntries stat calls and stall the explorer. Non-symlink rows are skipped,
  // so levels without links stay as cheap as before.
  await probeSymlinkTargets(rows, gate)
  // File sizes AFTER the symlink probe: a link row's size is its target's,
  // and a broken link gets none. Directory sums are deliberately NOT computed
  // inline — they are fetched separately via `fs.sizes` so listings never
  // stall on a deep folder walk.
  if (withSize)
await probeFileSizes(rows, gate)
  // Mark singleton-directory rows AFTER the symlink probe (it finalizes
  // isDir/broken), so the client can fold compact chains without an extra
  // round trip per collapsed level. A TRUNCATED level is skipped entirely: the
  // rows on screen are a slice of a level too wide to be worth folding, and
  // the fold mark would be decided by the cap rather than by the directory.
  if (!truncated)
    await probeCompactRows(rows, exclude, gate)
  rows.sort(compareEntries)
  return { path, entries: rows, truncated }
}

/**
 * In-flight filesystem probes ONE listing request may run across ALL of its
 * levels. The per-level bounds below are exactly that — per level — while a
 * batch request lists up to `FS_TREES_MAX_PATHS` levels concurrently
 * (`fs.trees`), so without a shared budget a cold mount of a wide tree could
 * hold levels × per-level probes open at once (64 × 32). Equal to the
 * per-level constant on purpose: a single-level listing behaves as before.
 */
export const PROBE_BUDGET = 32

/** A FIFO gate bounding how many probe operations run at the same time. */
export interface ProbeGate {
  /**
   * Run one probe operation under the gate.
   * @param task - the probe; it must not acquire the gate itself.
   * @returns the task's own result.
   */
  run: <T>(task: () => Promise<T>) => Promise<T>
}

/**
 * Create the probe gate one listing request shares across its levels.
 * @param limit - maximum probes in flight; below 1 is clamped to 1.
 * @returns the gate.
 */
export function createProbeGate(limit = PROBE_BUDGET): ProbeGate {
  const max = Math.max(1, Math.floor(limit))
  let active = 0
  const waiting: (() => void)[] = []
  const acquire = (): Promise<void> => new Promise((resolve) => {
    if (active < max) {
      active += 1
      resolve()
      return
    }
    waiting.push(() => { active += 1; resolve() })
  })
  const release = (): void => {
    active -= 1
    // Hand the freed slot straight to the next waiter (it re-increments), so
    // `active` never reports fewer probes than are actually running.
    waiting.shift()?.()
  }
  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire()
      try {
        return await task()
      }
      finally {
        release()
      }
    },
  }
}

/**
 * Visit every item with at most `concurrency` visitors in flight, in order.
 */
async function forEachItem<T>(items: readonly T[], concurrency: number, visit: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0)
return
  let next = 0
  const workers = Array.from({
    length: Math.min(concurrency, items.length),
  }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length)
        return
      await visit(items[index]!)
    }
  })
  await Promise.all(workers)
}

/**
 * Run one FILESYSTEM probe under the request's budget.
 *
 * The slot is taken here, around the syscall, not around the row visit: a row
 * the visitor skips without touching the filesystem must not spend budget.
 * @param gate - the request's gate, or absent for an unbounded probe.
 * @param task - the probe operation.
 * @returns the probe's own result.
 */
function runProbe<T>(gate: ProbeGate | undefined, task: () => Promise<T>): Promise<T> {
  return gate === undefined
    ? task()
    : gate.run(task)
}

/** Probe each symlink row's target once (bounded concurrency, order-preserving). */
async function probeSymlinkTargets(rows: SidebarFsEntry[], gate?: ProbeGate, concurrency = SYMLINK_PROBE_CONCURRENCY): Promise<void> {
  await forEachItem(rows, concurrency, async (row) => {
    if (!row.isSymlink)
      return
    // stat follows the chain; any failure (missing target, ELOOP, permission)
    // leaves the row as a broken file-shaped link the editor refuses to read.
    const info = await runProbe(gate, () => stat(row.path)).catch(() => undefined)
    row.isDir = info !== undefined
      ? info.isDirectory()
      : row.isDir
    row.broken = info === undefined
  })
}

/** How many file-size probes run in flight during one level listing. */
const SIZE_PROBE_CONCURRENCY = 32

/**
 * How many FILE rows of ONE level are stat'ed for their size.
 * Matches the default `listLimit` (1000) so normal directories never leave
 * trailing rows blank while still capping pathological wide levels.
 */
const SIZE_PROBE_MAX = 1000

/**
 * Fill each FILE row's `size`: `lstat` for regular files, `stat` for symlinks
 * (so a link shows its target's size, not the link path length). Directories
 * and broken links are skipped; directory totals arrive separately via
 * {@link measureDirectories}.
 */
async function probeFileSizes(rows: SidebarFsEntry[], gate?: ProbeGate, concurrency = SIZE_PROBE_CONCURRENCY): Promise<void> {
  let probed = 0
  await forEachItem(rows, concurrency, async (row) => {
    if (row.broken || row.isDir)
return
    if (probed >= SIZE_PROBE_MAX)
return
    probed += 1
    const info = await runProbe(gate, () => (row.isSymlink
? stat(row.path)
: lstat(row.path))).catch(() => undefined)
    if (info === undefined)
return
    if (info.isDirectory()) {
      row.isDir = true
      return
    }
    row.size = info.size
  })
}

/** Max filesystem entries (files + dirs) visited by one directory-size walk. */
const DIR_SIZE_MAX_NODES = 150_000

/** Wall-clock budget of one directory-size walk, in milliseconds. */
const DIR_SIZE_BUDGET_MS = 5_000

/** Max directory nesting depth descended by one directory-size walk. */
const DIR_SIZE_MAX_DEPTH = 32

/** How long a cached folder size stays valid, in milliseconds. */
const DIR_SIZE_CACHE_TTL_MS = 30_000

/** Bound of the directory-size cache (includes bottom-up cached subdirs). */
const DIR_SIZE_CACHE_MAX = 2_048

/** How many top-level directory walks run concurrently in one `fs.sizes` request. */
const DIR_SIZE_CONCURRENCY = 4

/** How many `lstat` calls run in parallel within one directory during a walk. */
const DIR_SIZE_STAT_CONCURRENCY = 32

/** One directory row's measured footprint. */
export interface DirectorySize {
  /** Total bytes of regular files below the directory (symlinks excluded). */
  size: number
  /** True when the walk hit a budget or unreadable child (`size` is a lower bound). */
  approx: boolean
}

const dirSizeCache = new Map<string, { at: number, size: number, approx: boolean }>()

function dirSizeCacheKey(path: string, exclude?: ExcludeMatcher): string {
  return `${path}\0${exclude?.key ?? ''}`
}

function setDirSizeCache(key: string, entry: { at: number, size: number, approx: boolean }): void {
  if (dirSizeCache.has(key)) {
 dirSizeCache.delete(key)
}
  else if (dirSizeCache.size >= DIR_SIZE_CACHE_MAX) {
    const oldest = dirSizeCache.keys().next().value
    if (oldest !== undefined)
dirSizeCache.delete(oldest)
  }
  dirSizeCache.set(key, entry)
}

/** Whether two normalized paths refer to the same directory or an ancestor/descendant pair. */
function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`)
}

/**
 * Drop cached folder sizes and detach in-flight walks affected by a change at
 * `path` (the path itself, all descendants, and all ancestors), or clear
 * everything when omitted.
 */
function invalidateDirectorySizeCache(path?: string): void {
  if (path === undefined) {
    dirSizeCache.clear()
    for (const entry of dirSizeInFlight.values())
      entry.invalidated = true
    dirSizeInFlight.clear()
    return
  }
  const target = resolve(path)
  for (const key of dirSizeCache.keys()) {
    const cached = key.slice(0, key.indexOf('\0'))
    if (pathsOverlap(cached, target))
      dirSizeCache.delete(key)
  }
  for (const [key, entry] of dirSizeInFlight.entries()) {
    const cached = key.slice(0, key.indexOf('\0'))
    if (pathsOverlap(cached, target)) {
      entry.invalidated = true
      dirSizeInFlight.delete(key)
    }
  }
}

/** Singleflight entry for an in-flight cacheable directory walk. */
interface InFlightDirSize {
  promise: Promise<DirectorySize | undefined>
  controller: AbortController
  waiters: number
  invalidated: boolean
}

const dirSizeInFlight = new Map<string, InFlightDirSize>()

/**
 * Wait on an in-flight walk while respecting the caller's own `AbortSignal`:
 * aborting one caller detaches it immediately and cancels the underlying walk
 * only when the last waiter leaves.
 */
function awaitInFlight(entry: InFlightDirSize, signal?: AbortSignal): Promise<DirectorySize | undefined> {
  if (signal === undefined)
    return entry.promise
  if (signal.aborted) {
    entry.waiters -= 1
    if (entry.waiters <= 0)
      entry.controller.abort()
    return Promise.resolve(undefined)
  }
  return new Promise<DirectorySize | undefined>((resolvePromise) => {
    let settled = false
    const onAbort = (): void => {
      if (settled)
        return
      settled = true
      entry.waiters -= 1
      if (entry.waiters <= 0)
        entry.controller.abort()
      resolvePromise(undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void entry.promise.then((result) => {
      if (settled)
        return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolvePromise(result)
    }, () => {
      if (settled)
        return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolvePromise(undefined)
    })
  })
}

/**
 * Sum regular file bytes below `root` with bottom-up subtree memoization,
 * parallel `lstat`, exclude filtering, symlink loop protection, and
 * node/depth/time/abort budgets.
 *
 * Completed exact subtrees (`approx === false`) are written to
 * {@link dirSizeCache} as the walk unwinds, so measuring a parent populates
 * its children for subsequent expands or sibling requests. Subtrees cut short
 * by the parent's shared budget are NOT cached as child entries, so a slow
 * sibling can never poison another folder's cached size.
 *
 * @param root - absolute directory path (already resolved by the caller).
 * @param exclude - compiled `explorerExclude` matcher, or absent.
 * @param gate - shared probe budget for the request.
 * @param budgetMs - test seam overriding {@link DIR_SIZE_BUDGET_MS}; custom
 *  values bypass the production cache and singleflight table.
 * @param signal - optional abort signal to cancel the walk promptly.
 * @returns the measured size, or undefined when the root is unreadable or aborted.
 */
export async function measureDirectory(
  root: string,
  exclude?: ExcludeMatcher,
  gate?: ProbeGate,
  budgetMs = DIR_SIZE_BUDGET_MS,
  signal?: AbortSignal,
): Promise<DirectorySize | undefined> {
  if (signal?.aborted === true)
    return undefined
  const key = dirSizeCacheKey(root, exclude)
  const cacheable = budgetMs === DIR_SIZE_BUDGET_MS
  if (cacheable) {
    const cached = dirSizeCache.get(key)
    if (cached !== undefined && Date.now() - cached.at < DIR_SIZE_CACHE_TTL_MS) {
      return { size: cached.size, approx: cached.approx }
    }
    const existing = dirSizeInFlight.get(key)
    if (existing !== undefined) {
      existing.waiters += 1
      return awaitInFlight(existing, signal)
    }
    const controller = new AbortController()
    const entry: InFlightDirSize = {
      controller,
      waiters: 1,
      invalidated: false,
      promise: Promise.resolve(undefined),
    }
    entry.promise = walkDirectoryRoot(root, exclude, gate, budgetMs, () => !entry.invalidated, controller.signal)
      .finally(() => {
        if (dirSizeInFlight.get(key) === entry)
          dirSizeInFlight.delete(key)
      })
    dirSizeInFlight.set(key, entry)
    return awaitInFlight(entry, signal)
  }
  return walkDirectoryRoot(root, exclude, gate, budgetMs, () => false, signal)
}

async function walkDirectoryRoot(
  root: string,
  exclude: ExcludeMatcher | undefined,
  gate: ProbeGate | undefined,
  budgetMs: number,
  canCache: () => boolean,
  signal: AbortSignal | undefined,
): Promise<DirectorySize | undefined> {
  const deadline = Date.now() + budgetMs
  let visited = 0
  const isAborted = (): boolean => signal?.aborted === true

  interface WalkResult {
    size: number
    approx: boolean
    aborted: boolean
  }

  const walk = async (dirPath: string, depth: number): Promise<WalkResult | undefined> => {
    if (isAborted())
      return { size: 0, approx: true, aborted: true }
    const key = dirSizeCacheKey(dirPath, exclude)
    if (canCache() && depth > 0) {
      const cached = dirSizeCache.get(key)
      if (cached !== undefined && Date.now() - cached.at < DIR_SIZE_CACHE_TTL_MS) {
        return { size: cached.size, approx: cached.approx, aborted: false }
      }
    }
    if (visited >= DIR_SIZE_MAX_NODES || Date.now() > deadline) {
      return { size: 0, approx: true, aborted: false }
    }
    let dirents
    try {
      dirents = await runProbe(gate, () => readdir(dirPath, { withFileTypes: true }))
    }
    catch {
      if (depth === 0)
        return undefined
      return { size: 0, approx: true, aborted: false }
    }
    if (isAborted())
      return { size: 0, approx: true, aborted: true }
    const prefix = dirPath.endsWith(sep)
      ? dirPath
      : `${dirPath}${sep}`
    const files: string[] = []
    const subdirs: string[] = []
    let dirTotal = 0
    let dirApprox = false
    for (const dirent of dirents) {
      if (isAborted())
        return { size: 0, approx: true, aborted: true }
      if (visited >= DIR_SIZE_MAX_NODES || Date.now() > deadline) {
        dirApprox = true
        break
      }
      visited += 1
      if (dirent.isSymbolicLink())
        continue
      const childPath = `${prefix}${dirent.name}`
      if (exclude !== undefined && exclude(childPath, dirent.name))
        continue
      if (dirent.isDirectory()) {
        subdirs.push(childPath)
      }
      else if (dirent.isFile()) {
        files.push(childPath)
      }
    }
    if (files.length > 0) {
      await forEachItem(files, DIR_SIZE_STAT_CONCURRENCY, async (filePath) => {
        if (isAborted())
          return
        if (Date.now() > deadline) {
          dirApprox = true
          return
        }
        const info = await runProbe(gate, () => lstat(filePath)).catch(() => undefined)
        if (info === undefined) {
          dirApprox = true
          return
        }
        dirTotal += info.size
      })
      if (isAborted())
        return { size: 0, approx: true, aborted: true }
    }
    if (subdirs.length > 0) {
      if (depth + 1 > DIR_SIZE_MAX_DEPTH) {
        dirApprox = true
      }
      else {
        for (const subdir of subdirs) {
          if (isAborted())
            return { size: 0, approx: true, aborted: true }
          if (visited >= DIR_SIZE_MAX_NODES || Date.now() > deadline) {
            dirApprox = true
            break
          }
          const sub = await walk(subdir, depth + 1)
          if (sub === undefined) {
            dirApprox = true
            continue
          }
          if (sub.aborted)
            return { size: 0, approx: true, aborted: true }
          dirTotal += sub.size
          if (sub.approx)
            dirApprox = true
        }
      }
    }
    if (isAborted())
      return { size: 0, approx: true, aborted: true }
    if (canCache() && (depth === 0 || !dirApprox)) {
      setDirSizeCache(key, {
        at: Date.now(),
        size: dirTotal,
        approx: dirApprox,
      })
    }
    return { size: dirTotal, approx: dirApprox, aborted: false }
  }

  const outcome = await walk(root, 0)
  if (outcome === undefined || outcome.aborted)
    return undefined
  return { size: outcome.size, approx: outcome.approx }
}

/**
 * Measure a set of directories for the explorer's size column (`fs.sizes`).
 *
 * Directories are measured with bounded concurrency under one shared
 * {@link ProbeGate}; bottom-up memoization and singleflight dedup ensure
 * overlapping parent/child paths do not duplicate work.
 */
export async function measureDirectories(
  paths: readonly string[],
  exclude?: ExcludeMatcher,
  gate?: ProbeGate,
  signal?: AbortSignal,
): Promise<{ path: string, size: number, approx?: boolean }[]> {
  const results = new Array<{ path: string, size: number, approx?: boolean } | undefined>(paths.length)
  // Schedule deeper paths before their parents so small children finish fast
  // and populate the cache for their ancestors' bottom-up sums.
  const order = paths.map((path, index) => ({ path, index })).sort((a, b) => b.path.length - a.path.length)
  await forEachItem(order, DIR_SIZE_CONCURRENCY, async ({ path, index }) => {
    if (signal?.aborted === true)
return
    const measured = await measureDirectory(path, exclude, gate, DIR_SIZE_BUDGET_MS, signal)
    if (measured === undefined)
return
    results[index] = {
      path,
      size: measured.size,
      ...(measured.approx
? { approx: true }
: {}),
    }
  })
  return results.filter((entry): entry is { path: string, size: number, approx?: boolean } => entry !== undefined)
}

/** How many compact probes run in flight during one level listing. */
const COMPACT_PROBE_CONCURRENCY = 32

/**
 * How many children of ONE level are probed for the singleton fold mark.
 *
 * Folding is decorative — it decides whether a row renders as `a/b/c` instead
 * of three rows — so a wide level must not pay one `opendir` per directory row:
 * a cold listing of a 100-directory level issued 100 syscalls to decorate rows
 * the user may never look at. Past this many ELIGIBLE directory rows the
 * remaining rows are simply left unmarked (an un-folded listing), in row order.
 */
const COMPACT_PROBE_MAX = 32

/**
 * Mark each directory row whose contents are EXACTLY one non-symlink child
 * (`compact`), so the explorer can fold singleton chains into one breadcrumb
 * row. The terminal link (sole FILE child) is marked too: the client
 * preloads marked levels to stabilize the fold label before expansion.
 * Bounded concurrency like the symlink probe: each probe is one opendir + up
 * to two dirent reads, so a directory-heavy level stays responsive. A shared
 * {@link ProbeGate} also keeps a whole batch's levels within one probe budget,
 * and at most {@link COMPACT_PROBE_MAX} rows of one level are probed at all.
 * Probe failures (unreadable child level) leave the row unmarked — it simply
 * does not fold.
 */
async function probeCompactRows(rows: SidebarFsEntry[], exclude?: ExcludeMatcher, gate?: ProbeGate, concurrency = COMPACT_PROBE_CONCURRENCY): Promise<void> {
  let probed = 0
  await forEachItem(rows, concurrency, async (row) => {
    if (!row.isDir || row.broken)
      return
    // The cap counts PROBES, not rows visited: rows the visitor skips (files,
    // broken links) cost nothing, and the increment happens before the await
    // so concurrent workers cannot overshoot it.
    if (probed >= COMPACT_PROBE_MAX)
      return
    probed += 1
    if (await runProbe(gate, () => hasSingletonChild(row.path, exclude)))
      row.compact = true
  })
}

/**
 * Whether `dir` holds exactly one EFFECTIVE entry (POSIX-hidden entries —
 * dot-prefixed, e.g. macOS's `.DS_Store` — don't count, and neither do
 * entries the user's exclude list removes) and that entry is NOT a symlink.
 * Symlink children never qualify: the client's fold chain follows `compact`
 * links eagerly, and a self-referential link would otherwise fold forever.
 * Hidden/excluded entries never qualify either: the client walks chains
 * with the same filters, so a fold never hides a visible row — the user's
 * "show hidden files" switch only affects rendering, never the fold itself.
 */
async function hasSingletonChild(dir: string, exclude?: ExcludeMatcher): Promise<boolean> {
  let level: Dir | undefined
  try {
    level = await opendir(dir)
    let only: Dirent | null = null
    for (;;) {
      const entry = await level.read()
      if (entry === null)
        break
      if (entry.name.startsWith('.'))
        continue
      if (exclude !== undefined && exclude(`${dir}${sep}${entry.name}`, entry.name))
        continue
      if (only !== null)
        return false
      only = entry
    }
    // A dirent's isSymbolicLink() never follows targets — exactly the
    // exclusion we want here (see above).
    return only !== null && !only.isSymbolicLink()
  }
  catch {
    return false
  }
  finally {
    await level?.close().catch(() => undefined)
  }
}

/** The root row label of a listing: the last path segment (or the full path at the filesystem root). */
export function rootLabel(path: string): string {
  const base = basename(path)
  return base !== ''
    ? base
    : path
}

/** Parent of a path, or undefined at the filesystem root (the explorer's "up" target). */
export function parentOf(path: string): string | undefined {
  const parent = dirname(path)
  return parent === path
    ? undefined
    : parent
}

/**
 * Normalize a caller-supplied path to an absolute, resolved path or throw
 * fs-error. `path.isAbsolute()` is the OS's own notion of absolute: POSIX
 * roots (`/...`), Windows drive letters (`C:\...`) and — on win32 — UNC
 * network shares (`\\server\share\...`); drive-relative forms (`C:foo`)
 * stay rejected.
 */
export function requireAbsolute(path: string): string {
  if (!isAbsolute(path)) {
    throw new SidebarError('fs-error', `"${path}" is not an absolute path`, 400)
  }
  return resolve(path)
}

/** Message text of an unknown thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}
