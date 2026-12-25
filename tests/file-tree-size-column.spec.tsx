import type { Root } from 'react-dom/client'
import type { FsLevel } from '../src/client/shell/api.ts'
// @vitest-environment jsdom
import { createRoot } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileTree } from '../src/client/explorer/file-tree.tsx'
import { api } from '../src/client/shell/api.ts'
import { setupReactAct } from './test-utils.ts'

setupReactAct()

let latestWatchOnStale: ((dirs: readonly string[]) => void) | null = null

vi.mock('../src/client/explorer/use-dir-watch.ts', () => ({
  useDirectoryWatch: vi.fn((options: { onStale?: (dirs: readonly string[]) => void }) => {
    latestWatchOnStale = options.onStale ?? null
  }),
}))

const ROOT = '/repo'

function baseProps(overrides: Partial<Parameters<typeof FileTree>[0]> = {}): Parameters<typeof FileTree>[0] {
  return {
    sessionId: 'sess-1',
    cwd: ROOT,
    expanded: [],
    revealed: [],
    onToggle: vi.fn(),
    onOpenFile: vi.fn(),
    onReferenceFile: vi.fn(),
    refreshTick: 0,
    onUploadRequest: vi.fn(),
    busy: false,
    ...overrides,
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('fileTree size column', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(api, 'gitStatus').mockResolvedValue({
      isRepo: false,
      entries: [],
    })
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => { root.unmount() })
    host.remove()
  })

  it('asks for sizes only when showFileSize is enabled', async () => {
    const treesSpy = vi.spyOn(api, 'fsTrees').mockResolvedValue({
      levels: [
{
        path: ROOT,
        truncated: false,
        entries: [
{
name: 'a.ts',
path: `${ROOT}/a.ts`,
isDir: false,
hidden: false,
isSymlink: false,
broken: false,
},
],
      },
],
    })
    const sizesSpy = vi.spyOn(api, 'fsSizes').mockResolvedValue({ sizes: [] })

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: false })} />) })
    await flush()

    expect(host.textContent).toContain('a.ts')
    expect(treesSpy).toHaveBeenCalledWith(
      { sessionId: 'sess-1', cwd: ROOT },
      [ROOT],
      undefined,
      undefined,
      false,
    )
    expect(sizesSpy).not.toHaveBeenCalled()
  })

  it('renders file sizes, folder recursive sums, root size, approx marker, and tooltip', async () => {
    vi.spyOn(api, 'fsTrees').mockResolvedValue({
      levels: [
{
        path: ROOT,
        truncated: false,
        entries: [
          {
name: 'src',
path: `${ROOT}/src`,
isDir: true,
hidden: false,
isSymlink: false,
broken: false,
},
          {
name: 'node_modules',
path: `${ROOT}/node_modules`,
isDir: true,
hidden: false,
isSymlink: false,
broken: false,
},
          {
name: 'README.md',
path: `${ROOT}/README.md`,
isDir: false,
hidden: false,
isSymlink: false,
broken: false,
size: 1536,
},
          {
name: 'broken',
path: `${ROOT}/broken`,
isDir: false,
hidden: false,
isSymlink: true,
broken: true,
},
        ],
      },
],
    })
    vi.spyOn(api, 'fsSizes').mockResolvedValue({
      sizes: [
        { path: ROOT, size: 20480, approx: true },
        { path: `${ROOT}/src`, size: 4096 },
        { path: `${ROOT}/node_modules`, size: 16384, approx: true },
      ],
    })

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: true })} />) })
    await flush()

    const spans = Array.from(host.querySelectorAll('span'))
    const fileSizeEl = spans.find(el => el.textContent === '1.5 KB')
    expect(fileSizeEl).toBeTruthy()
    expect(fileSizeEl?.getAttribute('title')).toBe('1 536 bytes')

    expect(spans.find(el => el.textContent === '4 KB')).toBeTruthy()
    const approxEl = spans.find(el => el.textContent === '≥16 KB')
    expect(approxEl?.getAttribute('data-approx')).toBe('true')
    expect(spans.find(el => el.textContent === '≥20 KB')).toBeTruthy()
    expect(spans.find(el => el.textContent === '0 B')).toBeUndefined()
  })

  it('requests the chain tail path for compact-folded folders', async () => {
    const levelsByPath: Record<string, FsLevel> = {
      [ROOT]: {
        path: ROOT,
        truncated: false,
        entries: [
          {
name: 'a',
path: `${ROOT}/a`,
isDir: true,
hidden: false,
isSymlink: false,
broken: false,
compact: true,
},
        ],
      },
      [`${ROOT}/a`]: {
        path: `${ROOT}/a`,
        truncated: false,
        entries: [
          {
name: 'b',
path: `${ROOT}/a/b`,
isDir: true,
hidden: false,
isSymlink: false,
broken: false,
},
        ],
      },
    }
    vi.spyOn(api, 'fsTrees').mockImplementation(async (_scope, paths) => ({
      levels: paths.map(p => levelsByPath[p] ?? { path: p, truncated: false, entries: [] }),
    }))
    const sizesSpy = vi.spyOn(api, 'fsSizes').mockImplementation(async (_scope, paths) => ({
      sizes: paths.map(p => ({
path: p,
size: p === `${ROOT}/a/b`
? 2048
: 4096,
})),
    }))

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: true })} />) })
    await flush()

    expect(host.textContent).toContain('a/b')
    expect(sizesSpy.mock.calls.some(call => call[1].includes(`${ROOT}/a/b`))).toBe(true)
    expect(host.textContent).toContain('2 KB')
  })

  it('aborts in-flight fsSizes and re-fetches when refreshTick increments', async () => {
    vi.spyOn(api, 'fsTrees').mockResolvedValue({
      levels: [
{
        path: ROOT,
        truncated: false,
        entries: [
{
name: 'src',
path: `${ROOT}/src`,
isDir: true,
hidden: false,
isSymlink: false,
broken: false,
},
],
      },
],
    })
    const signals: AbortSignal[] = []
    let callCount = 0
    vi.spyOn(api, 'fsSizes').mockImplementation(async (_scope, _paths, _exclude, signal) => {
      if (signal !== undefined)
signals.push(signal)
      callCount += 1
      return {
        sizes: [
          {
path: ROOT,
size: callCount === 1
? 1024
: 8192,
},
          {
path: `${ROOT}/src`,
size: callCount === 1
? 512
: 4096,
},
        ],
      }
    })

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: true, refreshTick: 0 })} />) })
    await flush()
    expect(host.textContent).toContain('512 B')
    expect(signals.length).toBeGreaterThan(0)
    const firstSignal = signals[0]!
    expect(firstSignal.aborted).toBe(false)

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: true, refreshTick: 1 })} />) })
    await flush()
    expect(firstSignal.aborted).toBe(true)
    expect(host.textContent).toContain('4 KB')
  })

  it('caps concurrent fsSizes chunk requests to at most 2 in flight', async () => {
    const dirs = Array.from({ length: 24 }, (_, idx) => ({
      name: `dir-${idx}`,
      path: `${ROOT}/dir-${idx}`,
      isDir: true,
      hidden: false,
      isSymlink: false,
      broken: false,
    }))
    vi.spyOn(api, 'fsTrees').mockResolvedValue({
      levels: [
        { path: ROOT, truncated: false, entries: dirs },
      ],
    })
    let inFlight = 0
    let maxInFlight = 0
    const pending: Array<() => void> = []
    const sizesSpy = vi.spyOn(api, 'fsSizes').mockImplementation((_scope, paths) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      return new Promise((resolve) => {
        pending.push(() => {
          inFlight -= 1
          resolve({
            sizes: paths.map(path => ({ path, size: 1024 })),
          })
        })
      })
    })

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: true })} />) })
    await flush()

    // 25 total paths (root + 24 dirs) -> 4 chunks of <= 8, only 2 started at once.
    expect(sizesSpy).toHaveBeenCalledTimes(2)
    expect(maxInFlight).toBe(2)

    while (pending.length > 0) {
      const next = pending.shift()!
      act(() => { next() })
      await flush()
    }

    expect(sizesSpy).toHaveBeenCalledTimes(4)
    expect(maxInFlight).toBe(2)
  })

  it('drops a late pre-invalidation fsSizes response after a partial directory invalidation', async () => {
    latestWatchOnStale = null
    vi.spyOn(api, 'fsTrees').mockResolvedValue({
      levels: [
        {
          path: ROOT,
          truncated: false,
          entries: [
            {
              name: 'src',
              path: `${ROOT}/src`,
              isDir: true,
              hidden: false,
              isSymlink: false,
              broken: false,
            },
          ],
        },
      ],
    })
    const calls: Array<{ paths: readonly string[], resolve: (sizes: { path: string, size: number }[]) => void }> = []
    vi.spyOn(api, 'fsSizes').mockImplementation((_scope, paths) => new Promise((resolve) => {
      calls.push({
paths,
resolve: sizes => resolve({ sizes }),
})
    }))

    act(() => { root.render(<FileTree {...baseProps({ showFileSize: true })} />) })
    await flush()
    expect(latestWatchOnStale).not.toBeNull()

    // Initial render requests root first, then `/repo/src` once `fsTrees` settles.
    const initialRootCall = calls.find(call => call.paths.includes(ROOT) && !call.paths.includes(`${ROOT}/src`))
    const initialSrcCall = calls.find(call => call.paths.includes(`${ROOT}/src`))
    expect(initialSrcCall).toBeTruthy()
    if (initialRootCall !== undefined) {
      act(() => {
 initialRootCall.resolve([
{ path: ROOT, size: 4096 },
])
})
      await flush()
    }

    // Directory changes while the first `/repo/src` measurement is still in flight.
    act(() => { latestWatchOnStale?.([`${ROOT}/src`]) })
    await flush()

    const refreshedCall = [...calls].reverse().find(call => call !== initialSrcCall && call.paths.includes(`${ROOT}/src`))
    expect(refreshedCall).toBeTruthy()

    // Newer measurement resolves first with 200 KB.
    act(() => {
      refreshedCall!.resolve([
        { path: ROOT, size: 204800 },
        { path: `${ROOT}/src`, size: 204800 },
      ])
    })
    await flush()
    expect(host.textContent).toContain('200 KB')

    // Older slow measurement arrives late with 100 KB — must NOT overwrite 200 KB.
    act(() => {
      initialSrcCall!.resolve([
        { path: ROOT, size: 102400 },
        { path: `${ROOT}/src`, size: 102400 },
      ])
    })
    await flush()
    expect(host.textContent).toContain('200 KB')
    expect(host.textContent).not.toContain('100 KB')
  })
})
