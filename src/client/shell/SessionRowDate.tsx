import type { ReactNode } from 'react'
import type { Context } from '../../shared/context-types.ts'
/**
 * Compact smart date label for left-sidebar session rows on touch devices.
 *
 * Registers into the host's official `sidebar.session.row.trailing` slot
 * without patching host files. Shows `HH:MM` for sessions updated today,
 * short day+month (e.g. `18 Ara` / `Dec 18`) for earlier days in the same
 * year, and day+month+2-digit year for older years.
 */
import { createElement, useCallback, useSyncExternalStore } from 'react'
import css from './session-row-date.module.css'

/** Format a session `updatedAt` epoch-ms timestamp into a compact smart label. */
export function formatSessionRowDate(updatedAt: number, now: number = Date.now(), locale?: string): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0)
return ''
  const date = new Date(updatedAt)
  if (Number.isNaN(date.getTime()))
return ''
  const ref = new Date(now)
  const sameYear = date.getFullYear() === ref.getFullYear()
  const sameDay = sameYear && date.getMonth() === ref.getMonth() && date.getDate() === ref.getDate()
  if (sameDay) {
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')
    return `${hours}:${minutes}`
  }
  const tag = locale && locale.trim() !== ''
? locale
: undefined
  try {
    return new Intl.DateTimeFormat(tag, sameYear
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: '2-digit' }).format(date)
  }
 catch {
    const day = String(date.getDate()).padStart(2, '0')
    const month = String(date.getMonth() + 1).padStart(2, '0')
    return sameYear
? `${day}.${month}`
: `${day}.${month}.${String(date.getFullYear()).slice(-2)}`
  }
}

interface SessionRowDateProps {
  sessionId: string
  sessions: Context['sessions']
  locale: Context['locale']
}

function SessionRowDate({ sessionId, sessions, locale }: SessionRowDateProps): ReactNode {
  const subscribeList = useCallback((listener: () => void) => sessions.list.subscribe(listener), [sessions])
  const getUpdatedAt = useCallback(() => sessions.list.getSnapshot().byId[sessionId]?.updatedAt, [sessions, sessionId])
  const updatedAt = useSyncExternalStore(subscribeList, getUpdatedAt, getUpdatedAt)

  const subscribeLocale = useCallback((listener: () => void) => locale.subscribe(listener), [locale])
  const getActiveLocale = useCallback(() => locale.getSnapshot().active, [locale])
  const activeLocale = useSyncExternalStore(subscribeLocale, getActiveLocale, getActiveLocale)

  if (updatedAt === undefined)
return null
  const label = formatSessionRowDate(updatedAt, Date.now(), activeLocale)
  if (label === '')
return null
  return (
    <span className={css.date} data-session-row-date="">
      {label}
    </span>
  )
}

/** Register the touch-device session row date into the host's trailing slot. */
export function registerSessionRowDate(ctx: Context): () => void {
  return ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
    name: 'sidebar.session.row.trailing',
    id: 'better-sidebar-session-date',
    order: 10,
  }, ({ sessionId }: { sessionId: string }) =>
    createElement(SessionRowDate, { sessionId, sessions: ctx.sessions, locale: ctx.locale })))
}
