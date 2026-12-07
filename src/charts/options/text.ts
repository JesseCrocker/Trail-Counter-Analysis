/**
 * Chart titles, one-line definitions and specific empty states (SPEC §6.1 wording by preset, §6.2, §7.6, §7.7).
 * Plain language for park staff; "Year" wording for the calendar preset, "Season" otherwise.
 */
import type { ScopeAnalysis } from '../../lib/types'
import type { ChartEmpty, ChartId, Metric } from './types'

type Noun = 'Year' | 'Season'

export function chartTitle(id: ChartId, noun: Noun): string {
  const n = noun.toLowerCase()
  switch (id) {
    case 'A1':
      return 'Users per hour of day'
    case 'A2':
      return 'Users per day of week'
    case 'A3':
      return `Users per day of ${n}`
    case 'A4':
      return 'Users per week'
    case 'A5':
      return 'Users per month'
    case 'A6':
      return `Total user days per ${n}`
    case 'A7':
      return `${noun}-to-${n} change`
    case 'A8':
      return 'Users by hour and weekday'
    case 'A10':
      return 'Share of users by site'
  }
}

/** Title used in export headers and file names (adds the metric for A4/A5 averages). */
export function chartExportTitle(id: ChartId, noun: Noun, metric: Metric): string {
  const t = chartTitle(id, noun)
  return (id === 'A4' || id === 'A5' || id === 'A10') && metric === 'avg' ? `${t} (average per complete day)` : t
}

export function chartDefinition(id: ChartId, noun: Noun, metric: Metric, weekStart: 'season' | 'iso'): string {
  const n = noun.toLowerCase()
  switch (id) {
    case 'A1':
      return 'Average users in each hour of the day, over complete days. The 24 columns add up to the average day.'
    case 'A2':
      return 'Average (mean) users per day for each day of the week, over complete days.'
    case 'A3':
      return `Total users on each day, with ${n}s lined up by date.`
    case 'A4': {
      const weeks = weekStart === 'iso' ? 'ISO weeks (Mon–Sun), lined up by week number' : `weeks counted from the start of the ${n}`
      return metric === 'avg'
        ? `Average users per complete day in each week (${weeks}).`
        : `Total users in each week (${weeks}).`
    }
    case 'A5':
      return metric === 'avg'
        ? `Average users per complete day in each month, in ${n} order.`
        : `Total users in each month, in ${n} order.`
    case 'A6':
      return `All users counted in each ${n}. The label on each column is its coverage: the share of hours recorded.`
    case 'A7':
      return `Change from the previous ${n}, comparing only the dates and hours recorded in both (like-for-like).`
    case 'A8':
      return 'Average users in each hour of each day of the week, over complete days. Darker means busier.'
    case 'A10':
      return metric === 'avg'
        ? `Each site's average users per complete day, as a share of the site averages added together: how busy each site is on days with full data, for all ${n}s combined and for each ${n}.`
        : `Each site's share of the All-sites total, for all ${n}s combined and for each ${n}.`
  }
}

/** Empty state shared by every chart when the scope has nothing to analyse (or null when it has data). */
export function scopeEmpty(scope: Pick<ScopeAnalysis, 'isAll' | 'sites' | 'seasonKeys'>, noun: Noun): ChartEmpty | null {
  const n = noun.toLowerCase()
  if (scope.isAll && scope.sites.length === 0) {
    return {
      title: 'No sites are included in the All-sites totals',
      body: 'Turn on "Include in All-sites totals" for at least one site under Sites.',
    }
  }
  if (scope.seasonKeys.length === 0) {
    return scope.isAll
      ? { title: `None of the included sites has data inside the ${n}`, body: `Check the ${n} dates under Season.` }
      : { title: `All data for this site is excluded or outside the ${n}`, body: `Check the exclusions and the ${n} dates.` }
  }
  return null
}

/** Empty state for the hour-of-day charts (A1, A8) when the scope has no hourly data. */
export function noHourlyEmpty(scope: Pick<ScopeAnalysis, 'isAll'>): ChartEmpty {
  return scope.isAll
    ? {
        title: 'Hour-of-day needs hourly data',
        body: 'None of the included sites records hourly counts; they record daily (or multi-hour) totals.',
      }
    : { title: 'Hour-of-day needs hourly data', body: 'This site records daily (or multi-hour) totals.' }
}

export const NO_COMPLETE_DAYS: ChartEmpty = {
  title: 'No complete days in this period',
  body: 'Averages need days with all 24 hours recorded. Try another season, or All seasons combined.',
}

export function needTwoSeasons(noun: Noun): ChartEmpty {
  const n = noun.toLowerCase()
  return { title: `Needs at least two ${n}s`, body: `A change can only be shown once there is data in two ${n}s.` }
}

export function needTwoSites(noun: Noun): ChartEmpty {
  return {
    title: 'Needs at least two sites',
    body: `This chart compares the sites included in the All-sites totals, and only one of them has data inside the ${noun.toLowerCase()} dates. Include another site under Sites, or add its files.`,
  }
}

/** A10 averages when no site has a complete day in any period (the card has no season choice to offer). */
export function noCompleteDaysAnyPeriod(noun: Noun): ChartEmpty {
  return {
    title: `No complete days in any ${noun.toLowerCase()}`,
    body: 'Averages need days with all 24 hours recorded, and none of the sites has one. Choose Total instead.',
  }
}

/** Empty state of a chart that belongs to the All-sites tab only (A10), if it is ever built for a site. */
export const ALL_SITES_ONLY_EMPTY: ChartEmpty = {
  title: 'Shown on the All sites tab',
  body: 'This chart compares the sites included in the All-sites totals.',
}

export function needConsecutiveSeasons(noun: Noun): ChartEmpty {
  const n = noun.toLowerCase()
  return {
    title: `Needs two ${n}s in a row`,
    body: `Each ${n} is compared with the one just before it, and no two ${n}s with data follow each other.`,
  }
}

/** Marker for All-sites averages estimated as a sum of per-site averages (SPEC §6.3). */
export const ESTIMATED_MARKER = 'estimated: sites cover different periods'

export const ESTIMATED_CAUTION =
  'Estimated: sites cover different periods. Fewer than 3 days had full data at every site, so the average adds up each site’s own average.'

export const COUNTER_PASSES_NOTE =
  'Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing laps, is counted each time.'
