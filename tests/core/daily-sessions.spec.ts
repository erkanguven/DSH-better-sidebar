/**
 * Daily Sessions grouping logic and official panel slot registration.
 */
import { describe, expect, it, vi } from 'vitest'
import { DAILY_SESSIONS_PANEL_ID, groupSessionsByDay, registerDailySessionsPanel } from '../../src/client/shell/DailySessionsPanel.tsx'
import type { Context, SidebarSessionSummary } from '../../src/shared/context-types.ts'

describe('groupSessionsByDay', () => {
  const now = new Date(2026, 11, 19, 21, 50, 0).getTime()
  const labels = { today: 'Today', yesterday: 'Yesterday', untitled: 'Untitled' }

  it('groups today expanded, yesterday and older days separately, sorted newest first', () => {
    const sessions: SidebarSessionSummary[] = [
      { id: 's-old', displayTitle: 'Old chat', updatedAt: new Date(2026, 11, 17, 11, 0).getTime() },
      { id: 's-today-1', displayTitle: 'Morning chat', updatedAt: new Date(2026, 11, 19, 9, 5).getTime() },
      { id: 's-today-2', displayTitle: 'Evening chat', updatedAt: new Date(2026, 11, 19, 21, 49).getTime(), running: true },
      { id: 's-yest', displayTitle: '', updatedAt: new Date(2026, 11, 18, 18, 30).getTime() },
      { id: 's-sub', displayTitle: 'Subagent', origin: 'subagent', parentId: 's-today-1', updatedAt: now },
      { id: 's-side', displayTitle: 'Sidechat', origin: 'side', parentId: 's-today-1', updatedAt: now },
      { id: 's-blank', displayTitle: '', blank: true, updatedAt: now },
    ]

    const groups = groupSessionsByDay(sessions, now, 'en-US', labels)
    expect(groups).toHaveLength(3)

    expect(groups[0]?.dayKey).toBe('2026-12-19')
    expect(groups[0]?.isToday).toBe(true)
    expect(groups[0]?.label).toContain('Today')
    expect(groups[0]?.items.map((i) => i.id)).toEqual(['s-today-2', 's-today-1'])
    expect(groups[0]?.items[0]?.timeLabel).toBe('21:49')
    expect(groups[0]?.items[0]?.running).toBe(true)
    expect(groups[0]?.items[1]?.timeLabel).toBe('09:05')

    expect(groups[1]?.dayKey).toBe('2026-12-18')
    expect(groups[1]?.isToday).toBe(false)
    expect(groups[1]?.label).toContain('Yesterday')
    expect(groups[1]?.items[0]?.title).toBe('Untitled')

    expect(groups[2]?.dayKey).toBe('2026-12-17')
    expect(groups[2]?.isToday).toBe(false)
    expect(groups[2]?.items[0]?.id).toBe('s-old')
  })

  it('moves an older session into Today when its updatedAt updates to today', () => {
    const updated: SidebarSessionSummary[] = [
      { id: 's-old', displayTitle: 'Resumed chat', updatedAt: new Date(2026, 11, 19, 21, 51).getTime() },
    ]
    const groups = groupSessionsByDay(updated, now, 'en-US', labels)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.isToday).toBe(true)
    expect(groups[0]?.items[0]?.id).toBe('s-old')
  })
})

describe('registerDailySessionsPanel', () => {
  it('registers both sidebar.panellist and main slots', () => {
    const register = vi.fn(() => () => {})
    const inject = vi.fn((_key: string, cb: () => () => void) => cb())
    const ctx = {
      slots: { inject, register },
      sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
      locale: { getSnapshot: () => ({ active: 'en' }), subscribe: () => () => {} },
    } as unknown as Context

    registerDailySessionsPanel(ctx)
    expect(inject).toHaveBeenCalledWith('sidebar.panellist', expect.any(Function))
    expect(inject).toHaveBeenCalledWith('main', expect.any(Function))
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'sidebar.panellist', id: DAILY_SESSIONS_PANEL_ID }),
      expect.any(Function),
    )
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'main', key: DAILY_SESSIONS_PANEL_ID }),
      expect.any(Function),
    )
  })
})
