import { describe, expect, it } from 'vitest'
import {
  dayPositions,
  describeWindow,
  isoWeek,
  monthOrder,
  periodNoun,
  positionKey,
  seasonInfo,
  seasonPositionKey,
  seasonKeyOf,
  seasonLabel,
  seasonWindow,
  spansNewYear,
  weekOf,
} from '../../src/lib/season'
import type { SeasonConfig } from '../../src/lib/types'

const D = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)

const CAL: SeasonConfig = { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' }
const WINTER: SeasonConfig = { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' }
const SUMMER: SeasonConfig = { preset: 'summer', startMonth: 5, startDay: 1, endMonth: 10, endDay: 31, weekStart: 'season' }
const custom = (sm: number, sd: number, em: number, ed: number, weekStart: SeasonConfig['weekStart'] = 'season'): SeasonConfig => ({
  preset: 'custom',
  startMonth: sm,
  startDay: sd,
  endMonth: em,
  endDay: ed,
  weekStart,
})

describe('spansNewYear', () => {
  it('is true only when start (month, day) is after end (month, day)', () => {
    expect(spansNewYear(WINTER)).toBe(true)
    expect(spansNewYear(CAL)).toBe(false)
    expect(spansNewYear(SUMMER)).toBe(false)
    expect(spansNewYear(custom(3, 1, 3, 1))).toBe(false) // a single day
    expect(spansNewYear(custom(1, 2, 1, 1))).toBe(true) // whole year starting Jan 2
    expect(spansNewYear(custom(2, 29, 2, 28))).toBe(true)
  })
})

describe('seasonWindow', () => {
  it('winter window spans New Year and counts Feb 29 in leap years', () => {
    // Nov 30 + Dec 31 + Jan 31 + Feb 28 + Mar 31 + Apr 30 + May 31 = 212
    expect(seasonWindow(2024, WINTER)).toEqual({ start: D(2024, 11, 1), endExclusive: D(2025, 6, 1), days: 212 })
    // Feb 2024 has 29 days
    expect(seasonWindow(2023, WINTER)).toEqual({ start: D(2023, 11, 1), endExclusive: D(2024, 6, 1), days: 213 })
  })

  it('calendar window is the calendar year', () => {
    expect(seasonWindow(2024, CAL)).toEqual({ start: D(2024, 1, 1), endExclusive: D(2025, 1, 1), days: 366 })
    expect(seasonWindow(2025, CAL)).toEqual({ start: D(2025, 1, 1), endExclusive: D(2026, 1, 1), days: 365 })
  })

  it('clamps a Feb 29 end by the leap status of the year the END falls in', () => {
    const s = custom(11, 1, 2, 29)
    // key 2023 ends in 2024 (leap): Feb 29 kept. 30 + 31 + 31 + 29 = 121
    expect(seasonWindow(2023, s)).toEqual({ start: D(2023, 11, 1), endExclusive: D(2024, 3, 1), days: 121 })
    // key 2024 ends in 2025: Feb 28. 30 + 31 + 31 + 28 = 120
    expect(seasonWindow(2024, s)).toEqual({ start: D(2024, 11, 1), endExclusive: D(2025, 3, 1), days: 120 })
  })

  it('clamps a Feb 29 start by the leap status of the start year', () => {
    const s = custom(2, 29, 6, 30)
    expect(seasonWindow(2023, s).start).toBe(D(2023, 2, 28))
    expect(seasonWindow(2024, s).start).toBe(D(2024, 2, 29))
    // Feb 28 + Mar..Jun (31 + 30 + 31 + 30 = 122) = 123 in both years
    expect(seasonWindow(2023, s).days).toBe(123)
    expect(seasonWindow(2024, s).days).toBe(123)
  })

  it('never lets two windows share a day (Feb 29 start with Feb 28 end)', () => {
    const s = custom(2, 29, 2, 28)
    // key 2022: Feb 28 2022 .. Feb 27 2023 (Feb 28 2023 starts season 2023)
    expect(seasonWindow(2022, s)).toEqual({ start: D(2022, 2, 28), endExclusive: D(2023, 2, 28), days: 365 })
    // key 2023: Feb 28 2023 .. Feb 28 2024
    expect(seasonWindow(2023, s)).toEqual({ start: D(2023, 2, 28), endExclusive: D(2024, 2, 29), days: 366 })
    // key 2024: Feb 29 2024 .. Feb 27 2025
    expect(seasonWindow(2024, s)).toEqual({ start: D(2024, 2, 29), endExclusive: D(2025, 2, 28), days: 365 })
    expect(seasonKeyOf(D(2023, 2, 28), s)).toBe(2023)
    expect(seasonKeyOf(D(2024, 2, 28), s)).toBe(2023)
    expect(seasonKeyOf(D(2024, 2, 29), s)).toBe(2024)
    expect(seasonKeyOf(D(2025, 2, 28), s)).toBe(2025)
  })
})

describe('seasonKeyOf', () => {
  it('keys winter days by the start year', () => {
    expect(seasonKeyOf(D(2024, 11, 1), WINTER)).toBe(2024)
    expect(seasonKeyOf(D(2024, 12, 31), WINTER)).toBe(2024)
    expect(seasonKeyOf(D(2025, 1, 1), WINTER)).toBe(2024)
    expect(seasonKeyOf(D(2025, 5, 31), WINTER)).toBe(2024)
    expect(seasonKeyOf(D(2024, 2, 29), WINTER)).toBe(2023)
  })

  it('returns null outside every window', () => {
    expect(seasonKeyOf(D(2024, 10, 31), WINTER)).toBeNull()
    expect(seasonKeyOf(D(2025, 6, 1), WINTER)).toBeNull()
    expect(seasonKeyOf(D(2025, 7, 15), WINTER)).toBeNull()
    expect(seasonKeyOf(D(2025, 4, 30), SUMMER)).toBeNull()
    expect(seasonKeyOf(D(2025, 11, 1), SUMMER)).toBeNull()
  })

  it('keys calendar days by their year', () => {
    expect(seasonKeyOf(D(2024, 1, 1), CAL)).toBe(2024)
    expect(seasonKeyOf(D(2024, 12, 31), CAL)).toBe(2024)
    expect(seasonKeyOf(D(2024, 2, 29), CAL)).toBe(2024)
  })

  it('uses clamped boundaries for Feb 29 ends and starts', () => {
    const endFeb29 = custom(11, 1, 2, 29)
    expect(seasonKeyOf(D(2024, 2, 29), endFeb29)).toBe(2023)
    expect(seasonKeyOf(D(2024, 3, 1), endFeb29)).toBeNull()
    expect(seasonKeyOf(D(2025, 2, 28), endFeb29)).toBe(2024)
    expect(seasonKeyOf(D(2025, 3, 1), endFeb29)).toBeNull()

    const startFeb29 = custom(2, 29, 6, 30)
    expect(seasonKeyOf(D(2023, 2, 28), startFeb29)).toBe(2023)
    expect(seasonKeyOf(D(2024, 2, 28), startFeb29)).toBeNull()
    expect(seasonKeyOf(D(2024, 2, 29), startFeb29)).toBe(2024)
  })

  it('is consistent with seasonWindow for every day of several years', () => {
    for (const s of [WINTER, CAL, SUMMER, custom(11, 1, 2, 29), custom(2, 29, 6, 30), custom(2, 29, 2, 28), custom(1, 2, 1, 1)]) {
      for (let d = D(2022, 1, 1); d < D(2026, 1, 1); d += 86_400_000) {
        const k = seasonKeyOf(d, s)
        if (k === null) {
          for (const kk of [new Date(d).getUTCFullYear() - 1, new Date(d).getUTCFullYear()]) {
            const w = seasonWindow(kk, s)
            expect(d >= w.start && d < w.endExclusive).toBe(false)
          }
        } else {
          const w = seasonWindow(k, s)
          expect(d >= w.start && d < w.endExclusive).toBe(true)
        }
      }
    }
  })
})

describe('labels and info', () => {
  it('labels single-year and New-Year-spanning seasons', () => {
    expect(seasonLabel(2025, CAL)).toBe('2025')
    expect(seasonLabel(2025, SUMMER)).toBe('2025')
    expect(seasonLabel(2024, WINTER)).toBe('2024–25')
    expect(seasonLabel(2009, WINTER)).toBe('2009–10')
    expect(seasonLabel(2099, WINTER)).toBe('2099–00')
  })

  it('builds SeasonInfo with colour slot = key mod 8', () => {
    expect(seasonInfo(2024, WINTER)).toEqual({
      key: 2024,
      label: '2024–25',
      start: D(2024, 11, 1),
      endExclusive: D(2025, 6, 1),
      days: 212,
      colorSlot: 0,
    })
    expect(seasonInfo(2025, CAL).colorSlot).toBe(1)
    expect(seasonInfo(2031, CAL).colorSlot).toBe(7)
    expect(seasonInfo(2032, CAL).colorSlot).toBe(0)
  })

  it('describes the window and picks the period noun', () => {
    expect(describeWindow(WINTER)).toBe('Nov 1 – May 31')
    expect(describeWindow(custom(2, 29, 6, 30))).toBe('Feb 29 – Jun 30')
    expect(periodNoun(CAL)).toBe('Year')
    expect(periodNoun(WINTER)).toBe('Season')
    expect(periodNoun(custom(1, 1, 12, 31))).toBe('Season')
  })
})

describe('dayPositions / positionKey / monthOrder', () => {
  it('lists winter positions in season order including Feb 29', () => {
    const p = dayPositions(WINTER)
    expect(p).toHaveLength(213)
    expect(p[0]).toEqual({ key: '11-01', label: 'Nov 1', month: 11, day: 1 })
    expect(p[61]).toEqual({ key: '01-01', label: 'Jan 1', month: 1, day: 1 }) // after 30 + 31 days
    expect(p[120]).toEqual({ key: '02-29', label: 'Feb 29', month: 2, day: 29 }) // 30 + 31 + 31 + 28
    expect(p[212]).toEqual({ key: '05-31', label: 'May 31', month: 5, day: 31 })
  })

  it('includes Feb 29 for calendar years and excludes it when the window does not reach it', () => {
    const cal = dayPositions(CAL)
    expect(cal).toHaveLength(366)
    expect(cal[59].key).toBe('02-29')
    expect(dayPositions(SUMMER)).toHaveLength(184)
    expect(dayPositions(SUMMER).some((x) => x.key === '02-29')).toBe(false)
    const toFeb28 = dayPositions(custom(11, 1, 2, 28))
    expect(toFeb28).toHaveLength(120)
    expect(toFeb28[toFeb28.length - 1].key).toBe('02-28')
    const toFeb29 = dayPositions(custom(11, 1, 2, 29))
    expect(toFeb29[toFeb29.length - 1].key).toBe('02-29')
  })

  it('wraps a whole-year window that starts on Jan 2', () => {
    const p = dayPositions(custom(1, 2, 1, 1))
    expect(p).toHaveLength(366)
    expect(p[0].key).toBe('01-02')
    expect(p[365].key).toBe('01-01')
  })

  it('formats MM-DD position keys', () => {
    expect(positionKey(D(2025, 3, 7))).toBe('03-07')
    expect(positionKey(Date.UTC(2024, 1, 29, 23))).toBe('02-29')
  })

  it('places a season start clamped from Feb 29 to Feb 28 at the "02-29" position (SPEC §4)', () => {
    for (const s of [custom(2, 29, 6, 30), custom(2, 29, 2, 28), custom(2, 29, 2, 29)]) {
      const first = seasonWindow(2025, s).start
      expect(first).toBe(D(2025, 2, 28))
      expect(seasonPositionKey(first, s)).toBe('02-29')
      expect(dayPositions(s)[0].key).toBe('02-29')
      expect(seasonPositionKey(D(2025, 3, 1), s)).toBe('03-01')
    }
    // Leap years keep the real Feb 29; other windows keep the plain key; a clamped END stays on Feb 28.
    expect(seasonPositionKey(D(2024, 2, 29), custom(2, 29, 6, 30))).toBe('02-29')
    expect(seasonPositionKey(D(2024, 2, 28), custom(2, 28, 6, 30))).toBe('02-28')
    expect(seasonPositionKey(D(2025, 2, 28), WINTER)).toBe('02-28')
    expect(seasonPositionKey(D(2025, 2, 28), custom(11, 1, 2, 29))).toBe('02-28')
  })

  it('orders months by season', () => {
    expect(monthOrder(WINTER)).toEqual([11, 12, 1, 2, 3, 4, 5])
    expect(monthOrder(CAL)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(monthOrder(SUMMER)).toEqual([5, 6, 7, 8, 9, 10])
    // Nov 15 – Nov 10 opens and closes in November: the two parts are different periods, so November is listed twice.
    expect(monthOrder(custom(11, 15, 11, 10))).toEqual([11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    // Same month without spanning New Year: one month.
    expect(monthOrder(custom(7, 1, 7, 20))).toEqual([7])
    expect(monthOrder(custom(7, 1, 6, 30))).toEqual([7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6])
  })
})

describe('isoWeek', () => {
  it('handles week 1 that starts in the previous December', () => {
    expect(isoWeek(D(2025, 12, 29))).toEqual({ week: 1, year: 2026 }) // Monday
    expect(isoWeek(D(2024, 12, 31))).toEqual({ week: 1, year: 2025 }) // Tuesday
  })

  it('handles week 53 that reaches into January', () => {
    expect(isoWeek(D(2021, 1, 1))).toEqual({ week: 53, year: 2020 }) // Friday
    expect(isoWeek(D(2021, 1, 3))).toEqual({ week: 53, year: 2020 }) // Sunday
    expect(isoWeek(D(2021, 1, 4))).toEqual({ week: 1, year: 2021 }) // Monday
    expect(isoWeek(D(2020, 12, 28))).toEqual({ week: 53, year: 2020 })
  })

  it('numbers mid-year weeks', () => {
    // Week 1 of 2025 starts Mon Dec 30 2024; Jun 15 2025 is 167 days later -> week 24 (its Sunday)
    expect(isoWeek(D(2025, 6, 15))).toEqual({ week: 24, year: 2025 })
    expect(isoWeek(D(2025, 6, 9))).toEqual({ week: 24, year: 2025 })
    expect(isoWeek(D(2025, 6, 8))).toEqual({ week: 23, year: 2025 })
  })
})

describe('weekOf', () => {
  it('season weeks are 7-day blocks from the window start, with a short last week', () => {
    expect(weekOf(D(2024, 11, 1), 2024, WINTER)).toEqual({ week: 1, weekYear: 2024, order: 0, start: D(2024, 11, 1), end: D(2024, 11, 7) })
    expect(weekOf(D(2024, 11, 8), 2024, WINTER)).toEqual({ week: 2, weekYear: 2024, order: 1, start: D(2024, 11, 8), end: D(2024, 11, 14) })
    // 212 days = 30 full weeks + 2 days (May 30-31 2025)
    expect(weekOf(D(2025, 5, 31), 2024, WINTER)).toEqual({ week: 31, weekYear: 2024, order: 30, start: D(2025, 5, 30), end: D(2025, 5, 31) })
    expect(weekOf(D(2025, 5, 29), 2024, WINTER).week).toBe(30)
    // 213 days in 2023-24 (leap): last week is May 29-31 2024
    expect(weekOf(D(2024, 5, 31), 2023, WINTER)).toEqual({ week: 31, weekYear: 2023, order: 30, start: D(2024, 5, 29), end: D(2024, 5, 31) })
  })

  it('ISO weeks are clipped to the window and ordered from the first Monday', () => {
    const iso = { ...WINTER, weekStart: 'iso' as const }
    // Nov 1 2024 is a Friday in ISO week 44 (Mon Oct 28 - Sun Nov 3)
    expect(weekOf(D(2024, 11, 1), 2024, iso)).toEqual({ week: 44, weekYear: 2024, order: 0, start: D(2024, 11, 1), end: D(2024, 11, 3) })
    expect(weekOf(D(2024, 11, 4), 2024, iso)).toEqual({ week: 45, weekYear: 2024, order: 1, start: D(2024, 11, 4), end: D(2024, 11, 10) })
    // Dec 30 2024 starts ISO week 1 of 2025, 9 weeks after Oct 28
    expect(weekOf(D(2025, 1, 1), 2024, iso)).toEqual({ week: 1, weekYear: 2025, order: 9, start: D(2024, 12, 30), end: D(2025, 1, 5) })
    // Last week: Mon May 26 2025, clipped at May 31
    expect(weekOf(D(2025, 5, 31), 2024, iso)).toEqual({ week: 22, weekYear: 2025, order: 30, start: D(2025, 5, 26), end: D(2025, 5, 31) })
  })

  it('ISO week 1 at the end of a calendar year belongs to the next ISO year but this season', () => {
    const iso = { ...CAL, weekStart: 'iso' as const }
    const r = weekOf(D(2025, 12, 30), 2025, iso)
    expect(r.week).toBe(1)
    expect(r.weekYear).toBe(2026)
    expect(r.start).toBe(D(2025, 12, 29))
    expect(r.end).toBe(D(2025, 12, 31))
    // Jan 1 2021 is in ISO week 53 of 2020, first week of season 2021
    expect(weekOf(D(2021, 1, 2), 2021, iso)).toEqual({ week: 53, weekYear: 2020, order: 0, start: D(2021, 1, 1), end: D(2021, 1, 3) })
  })
})
