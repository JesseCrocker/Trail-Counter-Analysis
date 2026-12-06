/** Default download file names (SPEC §8). Never derived from uploaded file names. */
import type { ProjectConfig } from './types'

export function slugify(s: string, fallback = 'item'): string {
  const slug = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug || fallback
}

export function projectSlug(config: Pick<ProjectConfig, 'projectName'>): string {
  return slugify(config.projectName || '', 'trail-counter')
}

/** "YYYY-MM-DD" from a local-wall-clock ISO string or now. */
export function dateStamp(isoLocal: string): string {
  return isoLocal.slice(0, 10)
}

export type ExportKind = 'project' | 'report' | 'charts' | 'hourly'

export function exportFileName(config: Pick<ProjectConfig, 'projectName'>, kind: ExportKind, isoLocal: string): string {
  const ext = kind === 'report' ? 'xlsx' : kind === 'hourly' ? 'csv' : 'zip'
  const label = kind === 'hourly' ? 'hourly-data' : kind
  return `${projectSlug(config)}-${label}-${dateStamp(isoLocal)}.${ext}`
}

export function chartFileName(
  config: Pick<ProjectConfig, 'projectName'>,
  scopeLabel: string,
  analysis: string,
  season: string | null,
  ext: 'png' | 'svg' | 'csv',
): string {
  const parts = [projectSlug(config), slugify(scopeLabel, 'scope'), slugify(analysis, 'chart')]
  if (season) parts.push(slugify(season, 'season'))
  return `${parts.join('_')}.${ext}`
}
