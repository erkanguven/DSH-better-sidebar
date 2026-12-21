/**
 * Daily Sessions panel (`sidebar.panellist` + `main` slot).
 *
 * Groups top-level sessions by local calendar day based on `updatedAt`:
 * today's sessions appear expanded row-by-row at the top, while every
 * earlier day is collapsed into its own expandable day group. Clicking any
 * session opens it directly via `uiWorkspace.openSession` (falling back to
 * `sessions.open`).
 */
import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context, SidebarSessionSummary } from '../../shared/context-types.ts'
import { t } from '../locales/index.ts'
import css from './daily-sessions.module.css'

export interface DailySessionItem {
  readonly id: string
  readonly title: string
  readonly updatedAt: number
  readonly timeLabel: string
  readonly running: boolean
}

export interface DailySessionGroup {
  readonly dayKey: string
  readonly label: string
  readonly isToday: boolean
  readonly items: readonly DailySessionItem[]
}

export interface DailySessionLabels {
  readonly today: string
  readonly yesterday: string
  readonly untitled: string
}

function localDayKey(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function formatShortDay(date: Date, sameYear: boolean, locale?: string): string {
  const tag = locale && locale.trim() !== '' ? locale : undefined
  try {
    return new Intl.DateTimeFormat(tag, sameYear
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: '2-digit' }).format(date)
  } catch {
    const day = String(date.getDate()).padStart(2, '0')
    const month = String(date.getMonth() + 1).padStart(2, '0')
    return sameYear ? `${day}.${month}` : `${day}.${month}.${String(date.getFullYear()).slice(-2)}`
  }
}

/**
 * Group top-level sessions by local calendar day (`updatedAt` descending).
 * Subagents, side conversations, and blank sessions are excluded.
 */
export function groupSessionsByDay(
  summaries: readonly SidebarSessionSummary[],
  now: number,
  locale: string | undefined,
  labels: DailySessionLabels,
): DailySessionGroup[] {
  const ref = new Date(now)
  const todayKey = localDayKey(ref)
  const yesterdayDate = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - 1)
  const yesterdayKey = localDayKey(yesterdayDate)
  const refYear = ref.getFullYear()

  const eligible = summaries
    .filter((s) =>
      s.origin === undefined
      && s.parentId === undefined
      && s.blank !== true
      && typeof s.updatedAt === 'number'
      && Number.isFinite(s.updatedAt)
      && s.updatedAt > 0,
    )
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id))

  const groups = new Map<string, { label: string; isToday: boolean; items: DailySessionItem[] }>()
  for (const s of eligible) {
    const ts = s.updatedAt!
    const date = new Date(ts)
    const key = localDayKey(date)
    let bucket = groups.get(key)
    if (bucket === undefined) {
      const shortDate = formatShortDay(date, date.getFullYear() === refYear, locale)
      const isToday = key === todayKey
      const label = isToday
        ? `${labels.today} · ${shortDate}`
        : key === yesterdayKey
          ? `${labels.yesterday} · ${shortDate}`
          : shortDate
      bucket = { label, isToday, items: [] }
      groups.set(key, bucket)
    }
    const trimmed = s.displayTitle?.trim() ?? ''
    bucket.items.push({
      id: s.id,
      title: trimmed !== '' ? trimmed : labels.untitled,
      updatedAt: ts,
      timeLabel: formatClock(date),
      running: s.running === true,
    })
  }

  return [...groups.entries()].map(([dayKey, value]) => ({
    dayKey,
    label: value.label,
    isToday: value.isToday,
    items: value.items,
  }))
}

interface WorkspaceNavigationFace {
  openSession?: (sessionId: string) => void
  clearMain?: () => void
  mainReference?: { sessionId?: string }
  selection?: { getSnapshot?: () => { sessionId?: string } | undefined }
}

interface BetterSidebarTabOpener {
  openTab?: (seed: { type: string }, scope?: { sessionId: string }) => void
}

function openSessionFromPanel(ctx: Context, sessionId: string): void {
  const probe = ctx as unknown as { get?: (name: string) => unknown }
  const uiWorkspace = probe.get?.('uiWorkspace') as WorkspaceNavigationFace | undefined
  if (typeof uiWorkspace?.openSession === 'function') {
    uiWorkspace.openSession(sessionId)
  } else {
    ctx.sessions.open?.(sessionId)
  }
  const betterSidebar = probe.get?.('betterSidebar') as BetterSidebarTabOpener | undefined
  betterSidebar?.openTab?.({ type: 'daily-sessions' }, { sessionId })
}

function clearIfOpenSession(ctx: Context, removedIds: ReadonlySet<string>): void {
  try {
    const uiWorkspace = (ctx as unknown as { get?: (name: string) => unknown }).get?.('uiWorkspace') as WorkspaceNavigationFace | undefined
    if (uiWorkspace === undefined || typeof uiWorkspace.clearMain !== 'function') return
    const activeId = uiWorkspace.mainReference?.sessionId
    const selectedId = uiWorkspace.selection?.getSnapshot?.()?.sessionId
    if ((typeof activeId === 'string' && removedIds.has(activeId))
      || (typeof selectedId === 'string' && removedIds.has(selectedId))) {
      uiWorkspace.clearMain()
    }
  } catch {
    // Best-effort clear after host commit.
  }
}

interface WipeResponsePayload {
  ok?: boolean
  error?: { message?: string }
  data?: { deleted?: string[]; cleaned?: string[] }
}

async function wipeSessionById(sessionId: string): Promise<string[]> {
  const response = await fetch('/api/session-wipe', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'delete', sessionId, confirm: true, force: true, stopActivity: true }),
  })
  let payload: WipeResponsePayload | null = null
  try {
    payload = await response.json() as WipeResponsePayload
  } catch {
    // Non-JSON response falls through to the HTTP status error below.
  }
  if (!response.ok || payload?.ok !== true) {
    throw new Error(payload?.error?.message ?? `HTTP ${response.status}`)
  }
  return [
    sessionId,
    ...(Array.isArray(payload.data?.deleted) ? payload.data.deleted : []),
    ...(Array.isArray(payload.data?.cleaned) ? payload.data.cleaned : []),
  ]
}

/** Daily Sessions sidebar tab view with multi-select and day-group permanent delete. */
export function DailySessionsPanel({ ctx, activeSessionId }: { ctx: Context; activeSessionId?: string }): ReactNode {
  const subscribeList = useCallback((listener: () => void) => ctx.sessions.list.subscribe(listener), [ctx])
  const getList = useCallback(() => ctx.sessions.list.getSnapshot(), [ctx])
  const listSnapshot = useSyncExternalStore(subscribeList, getList, getList)

  const subscribeLocale = useCallback((listener: () => void) => ctx.locale.subscribe(listener), [ctx])
  const getLocale = useCallback(() => ctx.locale.getSnapshot().active, [ctx])
  const activeLocale = useSyncExternalStore(subscribeLocale, getLocale, getLocale)

  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState<{ done: number; total: number } | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const groups = useMemo(() => {
    const summaries = Object.values(listSnapshot.byId)
    const allGroups = groupSessionsByDay(summaries, Date.now(), activeLocale, {
      today: t('dailySessionsToday'),
      yesterday: t('dailySessionsYesterday'),
      untitled: t('dailySessionsUntitled'),
    })
    const q = query.trim().toLowerCase()
    if (q === '') return allGroups
    return allGroups
      .map((g) => ({
        ...g,
        items: g.items.filter((item) => item.title.toLowerCase().includes(q)),
      }))
      .filter((g) => g.items.length > 0)
  }, [listSnapshot, activeLocale, query])

  const allVisibleIds = useMemo(() => groups.flatMap((g) => g.items.map((item) => item.id)), [groups])
  const totalCount = allVisibleIds.length
  const allVisibleSelected = totalCount > 0 && allVisibleIds.every((id) => selected.has(id))
  const searching = query.trim() !== ''
  const busy = deleting !== null

  const toggleGroup = (dayKey: string, currentlyOpen: boolean): void => {
    setToggled((prev) => ({ ...prev, [dayKey]: !currentlyOpen }))
  }

  const exitSelect = (): void => {
    if (busy) return
    setSelecting(false)
    setSelected(new Set())
    setConfirming(false)
    setDeleteError(null)
  }

  const toggleAllVisible = (): void => {
    if (busy || totalCount === 0) return
    setConfirming(false)
    setDeleteError(null)
    if (allVisibleSelected) {
      setSelected(new Set())
    } else {
      setSelected(new Set(allVisibleIds))
    }
  }

  const toggleOne = (id: string): void => {
    if (busy) return
    setConfirming(false)
    setDeleteError(null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleDayGroup = (group: DailySessionGroup): void => {
    if (busy) return
    setConfirming(false)
    setDeleteError(null)
    setSelected((prev) => {
      const next = new Set(prev)
      const allSelected = group.items.every((item) => next.has(item.id))
      for (const item of group.items) {
        if (allSelected) next.delete(item.id)
        else next.add(item.id)
      }
      return next
    })
  }

  const runBatchDelete = async (): Promise<void> => {
    const ids = [...selected]
    if (busy || ids.length === 0) return
    setDeleting({ done: 0, total: ids.length })
    setDeleteError(null)
    const removed = new Set<string>()
    let done = 0
    let lastError: string | null = null
    for (const id of ids) {
      try {
        const wiped = await wipeSessionById(id)
        for (const wid of wiped) removed.add(wid)
        done += 1
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
      setDeleting({ done, total: ids.length })
    }
    if (removed.size > 0) {
      clearIfOpenSession(ctx, removed)
      try {
        (ctx.sessions as { refresh?: () => void }).refresh?.()
      } catch {
        // Best-effort list refresh.
      }
    }
    setDeleting(null)
    setConfirming(false)
    if (lastError === null) {
      setSelecting(false)
      setSelected(new Set())
    } else {
      setSelected((prev) => new Set([...prev].filter((id) => !removed.has(id))))
      setDeleteError(lastError)
    }
  }

  return (
    <div className={css.root} data-daily-sessions-panel="">
      <div className={css.header}>
        <div className={css.titleWrap}>
          <h2 className={css.title}>{t('dailySessionsTitle')}</h2>
          <div className={css.headerActions}>
            <span className={css.totalBadge}>{totalCount}</span>
            {selecting && totalCount > 0 && (
              <button
                type="button"
                className={css.selectBtn}
                disabled={busy}
                onClick={toggleAllVisible}
              >
                {t('dailySessionsAll')}
              </button>
            )}
            {totalCount > 0 && (
              <button
                type="button"
                className={css.selectBtn}
                disabled={busy}
                onClick={() => {
                  if (selecting) exitSelect()
                  else setSelecting(true)
                }}
              >
                {selecting ? t('dailySessionsCancel') : t('dailySessionsSelect')}
              </button>
            )}
          </div>
        </div>
        <input
          type="search"
          className={css.search}
          value={query}
          onChange={(event) => { setQuery(event.target.value) }}
          placeholder={t('dailySessionsSearch')}
          aria-label={t('dailySessionsSearch')}
        />
      </div>

      <div className={css.body}>
        {groups.length === 0
          ? <div className={css.empty}>{t('dailySessionsEmpty')}</div>
          : groups.map((group) => {
              const isOpen = searching ? true : (toggled[group.dayKey] ?? group.isToday)
              const allInGroupSelected = group.items.length > 0 && group.items.every((item) => selected.has(item.id))
              return (
                <section key={group.dayKey} className={css.group}>
                  <div className={selecting ? css.groupHeaderRow : undefined}>
                    {selecting && (
                      <input
                        type="checkbox"
                        className={css.checkbox}
                        checked={allInGroupSelected}
                        disabled={busy}
                        aria-label={group.label}
                        onChange={() => { toggleDayGroup(group) }}
                      />
                    )}
                    <button
                      type="button"
                      className={css.groupHeader}
                      aria-expanded={isOpen}
                      onClick={() => { toggleGroup(group.dayKey, isOpen) }}
                    >
                      <span className={css.groupHeaderLeft}>
                        <span className={css.chevron} aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                        <span>{group.label}</span>
                      </span>
                      <span className={css.groupCount}>{group.items.length}</span>
                    </button>
                  </div>
                  {isOpen && (
                    <div className={css.rows}>
                      {group.items.map((item) => {
                        const checked = selected.has(item.id)
                        const isActive = !selecting && activeSessionId !== undefined && item.id === activeSessionId
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={css.row}
                            data-active={isActive ? 'true' : undefined}
                            disabled={busy}
                            onClick={() => {
                              if (selecting) toggleOne(item.id)
                              else openSessionFromPanel(ctx, item.id)
                            }}
                          >
                            <span className={css.rowLeft}>
                              {selecting && (
                                <input
                                  type="checkbox"
                                  className={css.checkbox}
                                  checked={checked}
                                  tabIndex={-1}
                                  readOnly
                                />
                              )}
                              {item.running && <span className={css.runningDot} aria-hidden="true" />}
                              <span className={css.rowTitle}>{item.title}</span>
                            </span>
                            <span className={css.rowTime}>{item.timeLabel}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </section>
              )
            })}
      </div>

      {selecting && (selected.size > 0 || deleteError !== null) && (
        <div className={css.actionBar}>
          {deleteError !== null && <div className={css.errorNote} role="alert">{deleteError}</div>}
          <div className={css.actionBarRow}>
            <span className={css.actionBarLabel}>
              {deleting !== null
                ? `${t('dailySessionsDeleting')} ${deleting.done}/${deleting.total}`
                : confirming
                  ? `${t('dailySessionsConfirmDelete')} (${selected.size})`
                  : `${selected.size}`}
            </span>
            <div className={css.actionBarBtns}>
              {confirming
                ? (
                    <>
                      <button type="button" className={css.selectBtn} disabled={busy} onClick={() => { setConfirming(false) }}>
                        {t('dailySessionsCancel')}
                      </button>
                      <button type="button" className={css.dangerBtn} disabled={busy} onClick={() => { void runBatchDelete() }}>
                        {t('dailySessionsDelete')} ({selected.size})
                      </button>
                    </>
                  )
                : (
                    <button
                      type="button"
                      className={css.dangerBtn}
                      disabled={busy || selected.size === 0}
                      onClick={() => { setConfirming(true) }}
                    >
                      {t('dailySessionsDelete')} ({selected.size})
                    </button>
                  )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
