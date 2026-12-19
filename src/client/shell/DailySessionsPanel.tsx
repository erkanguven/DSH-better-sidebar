/**
 * Daily Sessions panel (`sidebar.panellist` + `main` slot).
 *
 * Groups top-level sessions by local calendar day based on `updatedAt`:
 * today's sessions appear expanded row-by-row at the top, while every
 * earlier day is collapsed into its own expandable day group. Clicking any
 * session opens it directly via `uiWorkspace.openSession` (falling back to
 * `sessions.open`).
 */
import { createElement, useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Context, SidebarSessionSummary } from '../../shared/context-types.ts'
import { t } from '../locales/index.ts'
import css from './daily-sessions.module.css'

export const DAILY_SESSIONS_PANEL_ID = 'better-sidebar-daily-sessions'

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

function DailySessionsIcon({ size = 16 }: { size?: number }): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="3" width="12" height="11" rx="1.75" />
      <path d="M5 1.75v2.25M11 1.75v2.25M2 6.5h12" />
      <path d="M5 9.5h2M9 9.5h2M5 11.75h2" />
    </svg>
  )
}

interface WorkspaceNavigationFace {
  openSession?: (sessionId: string) => void
}

function openSessionFromPanel(ctx: Context, sessionId: string): void {
  const uiWorkspace = (ctx as unknown as { get?: (name: string) => unknown }).get?.('uiWorkspace') as WorkspaceNavigationFace | undefined
  if (typeof uiWorkspace?.openSession === 'function') {
    uiWorkspace.openSession(sessionId)
    return
  }
  ctx.sessions.open?.(sessionId)
}

function DailySessionsPanel({ ctx }: { ctx: Context }): ReactNode {
  const subscribeList = useCallback((listener: () => void) => ctx.sessions.list.subscribe(listener), [ctx])
  const getList = useCallback(() => ctx.sessions.list.getSnapshot(), [ctx])
  const listSnapshot = useSyncExternalStore(subscribeList, getList, getList)

  const subscribeLocale = useCallback((listener: () => void) => ctx.locale.subscribe(listener), [ctx])
  const getLocale = useCallback(() => ctx.locale.getSnapshot().active, [ctx])
  const activeLocale = useSyncExternalStore(subscribeLocale, getLocale, getLocale)

  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState<Record<string, boolean>>({})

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

  const totalCount = useMemo(() => groups.reduce((acc, g) => acc + g.items.length, 0), [groups])
  const searching = query.trim() !== ''

  const toggleGroup = (dayKey: string, currentlyOpen: boolean): void => {
    setToggled((prev) => ({ ...prev, [dayKey]: !currentlyOpen }))
  }

  return (
    <div className={css.root} data-daily-sessions-panel="">
      <div className={css.header}>
        <div className={css.titleWrap}>
          <h2 className={css.title}>{t('dailySessionsTitle')}</h2>
          <span className={css.totalBadge}>{totalCount}</span>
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
              return (
                <section key={group.dayKey} className={css.group}>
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
                  {isOpen && (
                    <div className={css.rows}>
                      {group.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={css.row}
                          onClick={() => { openSessionFromPanel(ctx, item.id) }}
                        >
                          <span className={css.rowLeft}>
                            {item.running && <span className={css.runningDot} aria-hidden="true" />}
                            <span className={css.rowTitle}>{item.title}</span>
                          </span>
                          <span className={css.rowTime}>{item.timeLabel}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )
            })}
      </div>
    </div>
  )
}

/** Register the Daily Sessions entry in `sidebar.panellist` and its `main` panel. */
export function registerDailySessionsPanel(ctx: Context): () => void {
  const offNav = ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: DAILY_SESSIONS_PANEL_ID,
        order: 7,
        label: () => t('dailySessionsNav'),
      },
      DailySessionsIcon,
    ),
  )
  const offMain = ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: DAILY_SESSIONS_PANEL_ID,
      },
      () => createElement(DailySessionsPanel, { ctx }),
    ),
  )
  return () => {
    offNav()
    offMain()
  }
}
