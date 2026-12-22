import type { Context } from '../../src/shared/context-types.ts'
/**
 * Smart compact date formatting and slot registration for mobile session rows.
 */
import { describe, expect, it, vi } from 'vitest'
import { formatSessionRowDate, registerSessionRowDate } from '../../src/client/shell/SessionRowDate.tsx'

describe('formatSessionRowDate', () => {
  const now = new Date(2026, 11, 19, 20, 44, 0).getTime()

  it('returns HH:MM for timestamps on the same calendar day', () => {
    const earlierToday = new Date(2026, 11, 19, 8, 5, 0).getTime()
    expect(formatSessionRowDate(earlierToday, now, 'tr-TR')).toBe('08:05')
  })

  it('returns localized short day and month for earlier days in the same year', () => {
    const yesterday = new Date(2026, 11, 18, 22, 10, 0).getTime()
    const label = formatSessionRowDate(yesterday, now, 'en-US')
    expect(label).toMatch(/Dec\s+18|18\s+Dec/)
  })

  it('includes a 2-digit year for timestamps from a previous year', () => {
    const lastYear = new Date(2025, 10, 4, 14, 0, 0).getTime()
    const label = formatSessionRowDate(lastYear, now, 'en-US')
    expect(label).toContain('25')
  })

  it('returns empty string for invalid or non-positive timestamps', () => {
    expect(formatSessionRowDate(0, now)).toBe('')
    expect(formatSessionRowDate(Number.NaN, now)).toBe('')
  })
})

describe('registerSessionRowDate', () => {
  it('injects into sidebar.session.row.trailing and registers the trailing item', () => {
    const register = vi.fn(() => () => {})
    const inject = vi.fn((_key: string, cb: () => () => void) => cb())
    const ctx = {
      slots: { inject, register },
      sessions: {
list: {
getSnapshot: () => ({ byId: {} }),
subscribe: () => () => {},
},
},
      locale: {
getSnapshot: () => ({ active: 'en' }),
subscribe: () => () => {},
},
    } as unknown as Context

    registerSessionRowDate(ctx)
    expect(inject).toHaveBeenCalledWith('sidebar.session.row.trailing', expect.any(Function))
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'sidebar.session.row.trailing',
        id: 'better-sidebar-session-date',
      }),
      expect.any(Function),
    )
  })
})
