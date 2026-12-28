import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { exactFileSize, formatFileSize, sizeLabel } from '../src/client/file-size.ts'
import { compileExcludePatterns } from '../src/host/fs/exclude-patterns.ts'
import {
  createProbeGate,
  invalidateDirectoryCache,
  listDirectory,
  measureDirectories,
  measureDirectory,
} from '../src/host/fs/fs-tree.ts'

describe('formatFileSize / sizeLabel / exactFileSize', () => {
  it('keeps small files as exact byte counts', () => {
    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(1)).toBe('1 B')
    expect(formatFileSize(999)).toBe('999 B')
  })

  it('uses 1024-based units with one decimal below ten and none from ten up', () => {
    expect(formatFileSize(1024)).toBe('1 KB')
    expect(formatFileSize(1536)).toBe('1.5 KB')
    expect(formatFileSize(10 * 1024)).toBe('10 KB')
    expect(formatFileSize(512 * 1024)).toBe('512 KB')
    expect(formatFileSize(1024 * 1024)).toBe('1 MB')
    expect(formatFileSize(Math.round(9.96 * 1024))).toBe('10 KB')
  })

  it('clamps invalid or negative input instead of printing NaN', () => {
    expect(formatFileSize(-10)).toBe('0 B')
    expect(formatFileSize(Number.NaN)).toBe('0 B')
    expect(formatFileSize(Number.POSITIVE_INFINITY)).toBe('0 B')
  })

  it('prefixes lower bounds with ≥ and omits missing measurements', () => {
    expect(sizeLabel(undefined, false)).toBeUndefined()
    expect(sizeLabel(undefined, true)).toBeUndefined()
    expect(sizeLabel(2048, false)).toBe('2 KB')
    expect(sizeLabel(2048, true)).toBe('≥2 KB')
  })

  it('formats exact byte counts with thin space grouping for tooltips', () => {
    expect(exactFileSize(0)).toBe('0 bytes')
    expect(exactFileSize(1234567)).toBe('1 234 567 bytes')
    expect(exactFileSize(-5)).toBe('0 bytes')
  })
})

describe('fs-tree file & directory size measurement', () => {
  let root: string

  beforeEach(async () => {
    invalidateDirectoryCache()
    root = await mkdtemp(join(tmpdir(), 'dsh-size-test-'))
  })

  afterEach(async () => {
    invalidateDirectoryCache()
    await rm(root, { recursive: true, force: true })
  })

  it('reports file sizes only when withSize is true and keeps cache entries separate', async () => {
    await writeFile(join(root, 'a.txt'), 'hello')
    await mkdir(join(root, 'sub'))

    const unsized = await listDirectory(root, 1000, undefined, createProbeGate(), false)
    expect(unsized.entries.find(e => e.name === 'a.txt')?.size).toBeUndefined()

    const sized = await listDirectory(root, 1000, undefined, createProbeGate(), true)
    expect(sized.entries.find(e => e.name === 'a.txt')?.size).toBe(5)
    expect(sized.entries.find(e => e.name === 'sub')?.size).toBeUndefined()
  })

  it('measures symlink target size for file rows and leaves broken symlinks blank', async () => {
    const target = join(root, 'target.txt')
    await writeFile(target, '1234567890')
    await symlink(target, join(root, 'good-link'))
    await symlink(join(root, 'missing.txt'), join(root, 'broken-link'))

    const listing = await listDirectory(root, 1000, undefined, createProbeGate(), true)
    expect(listing.entries.find(e => e.name === 'good-link')?.size).toBe(10)
    const broken = listing.entries.find(e => e.name === 'broken-link')
    expect(broken?.broken).toBe(true)
    expect(broken?.size).toBeUndefined()
  })

  it('sums directories recursively via measureDirectories without following symlinks', async () => {
    const sub = join(root, 'sub')
    const nested = join(sub, 'nested')
    await mkdir(nested, { recursive: true })
    await writeFile(join(root, 'top.bin'), Buffer.alloc(100))
    await writeFile(join(sub, 'mid.bin'), Buffer.alloc(250))
    await writeFile(join(nested, 'leaf.bin'), Buffer.alloc(50))
    await symlink(root, join(nested, 'loop'))

    const sizes = await measureDirectories([root, sub, nested], undefined, createProbeGate())
    expect(sizes).toEqual([
      { path: root, size: 400 },
      { path: sub, size: 300 },
      { path: nested, size: 50 },
    ])
  })

  it('populates exact child folder caches bottom-up when measuring a parent', async () => {
    const sub = join(root, 'sub')
    await mkdir(sub)
    const file = join(sub, 'data.bin')
    await writeFile(file, Buffer.alloc(123))

    const parentResult = await measureDirectory(root)
    expect(parentResult).toEqual({ size: 123, approx: false })

    // Remove the file WITHOUT invalidating cache: child should serve cached 123.
    await unlink(file)
    const cachedChild = await measureDirectory(sub)
    expect(cachedChild).toEqual({ size: 123, approx: false })

    // Invalidating the child drops both child and ancestor caches.
    invalidateDirectoryCache(sub)
    expect(await measureDirectory(sub)).toEqual({ size: 0, approx: false })
    expect(await measureDirectory(root)).toEqual({ size: 0, approx: false })
  })

  it('honors exclude patterns when summing directories', async () => {
    const kept = join(root, 'src')
    const ignored = join(root, 'node_modules')
    await mkdir(kept)
    await mkdir(ignored)
    await writeFile(join(kept, 'index.ts'), Buffer.alloc(80))
    await writeFile(join(ignored, 'huge.js'), Buffer.alloc(5000))

    const exclude = compileExcludePatterns(['node_modules'], root)
    const result = await measureDirectory(root, exclude)
    expect(result).toEqual({ size: 80, approx: false })
  })

  it('marks directory sum as approximate when time budget is exhausted', async () => {
    const sub = join(root, 'sub')
    await mkdir(sub)
    await writeFile(join(sub, 'a.bin'), Buffer.alloc(64))

    const result = await measureDirectory(root, undefined, createProbeGate(), -1)
    expect(result?.approx).toBe(true)
  })

  it('returns undefined when aborted via AbortSignal and does not poison cache', async () => {
    await writeFile(join(root, 'a.bin'), Buffer.alloc(42))
    const controller = new AbortController()
    controller.abort()

    const aborted = await measureDirectory(root, undefined, createProbeGate(), undefined, controller.signal)
    expect(aborted).toBeUndefined()

    const fresh = await measureDirectory(root, undefined, createProbeGate())
    expect(fresh).toEqual({ size: 42, approx: false })
  })

  it('detaches in-flight measurements on invalidation and never caches stale results', async () => {
    const sub = join(root, 'sub')
    await mkdir(sub)
    await writeFile(join(sub, 'a.bin'), Buffer.alloc(100))

    // Pause the first walk mid-flight using a custom gate that blocks on its 2nd probe (lstat/readdir of sub).
    let releaseFirst!: () => void
    let pausedResolve!: () => void
    const firstPaused = new Promise<void>((resolve) => { pausedResolve = resolve })
    let probes = 0
    const slowGate = {
      async run<T>(fn: () => Promise<T>): Promise<T> {
        probes += 1
        if (probes === 2) {
          pausedResolve()
          await new Promise<void>((resolve) => { releaseFirst = resolve })
        }
        return fn()
      },
    }

    const firstWalk = measureDirectory(root, undefined, slowGate)
    await firstPaused

    // Mutate the directory and invalidate while the first walk is still in flight.
    await writeFile(join(sub, 'b.bin'), Buffer.alloc(250))
    invalidateDirectoryCache(sub)

    // A second measurement must NOT coalesce onto the stale in-flight walk.
    const fresh = await measureDirectory(root, undefined, createProbeGate())
    expect(fresh).toEqual({ size: 350, approx: false })

    // Let the stale first walk finish and verify it does NOT overwrite the fresh cache entry.
    releaseFirst()
    await firstWalk

    // Delete files on disk WITHOUT invalidating: a cache hit must still return the fresh 350, not the stale 100.
    await unlink(join(sub, 'a.bin'))
    await unlink(join(sub, 'b.bin'))
    expect(await measureDirectory(root, undefined, createProbeGate())).toEqual({ size: 350, approx: false })
  })
})
