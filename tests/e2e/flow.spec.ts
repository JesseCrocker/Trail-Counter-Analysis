/**
 * End-to-end flow (SPEC §9): synthetic example data → combine → remove/restore a site → exclude → season → read report tables → download
 * the spreadsheet and the project zip → reload → restore the zip → same numbers → add a demo file again (duplicate).
 *
 * Privacy (SPEC §1.2): every request is recorded; the test fails on any cross-origin request, or on any request at
 * all after the initial page load (the deliberate reload starts a new initial load). Time model (SPEC §3): runs in
 * a non-UTC time zone.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { readFileSync } from 'node:fs'
import { generateSampleFiles } from '../../src/lib/sample'

test.use({ timezoneId: 'America/Denver', locale: 'en-US' })

const SAMPLE = generateSampleFiles()

const SEASON_SHEETS = [
  'About',
  'Season totals',
  'Share by site',
  'Monthly',
  'Weekly',
  'Day of week',
  'Hour of day',
  'Data – Season totals',
  'Data – Season change',
  'Data – Monthly',
  'Data – Weekly',
  'Data – Daily',
  'Data – Day of week',
  'Data – Hour of day',
  'Data – Hour x weekday',
  'Coverage',
  'Quality',
]

interface TableText {
  caption: string
  head: string[]
  rows: string[][]
}

type Numbers = Record<string, TableText>

type Phase = 'loading' | 'ready'

/** "12,345" → 12345 */
const num = (s: string): number => Number(s.replace(/,/g, '').replace('−', '-'))

/** Wait until no recompute is pending: the report overlay and the season "Updating…" line are gone. */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('.report-updating')).toHaveCount(0)
  await expect(page.locator('.season-updating')).toHaveCount(0)
}

/** A message banner by its title. */
function notice(page: Page, title: string | RegExp): Locator {
  return page.locator('.notices .banner-title', { hasText: title })
}

function chartCard(page: Page, chart: string): Locator {
  return page.locator(`#report .chart-card[data-chart="${chart}"]`)
}

/** Switch the report to a scope (tabs on a desktop viewport). */
async function showScope(page: Page, name: string): Promise<void> {
  const tab = page.locator('#report').getByRole('tab', { name, exact: true })
  await tab.click()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
}

/** Open a chart card's table view and read it as text. */
async function readTable(page: Page, chart: string): Promise<TableText> {
  const card = chartCard(page, chart)
  await card.scrollIntoViewIfNeeded()
  const toggle = card.getByRole('button', { name: 'Table', exact: true })
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  const table = card.locator('table')
  await expect(table).toBeVisible()
  return table.evaluate((t) => ({
    caption: t.querySelector('caption')?.textContent?.trim() ?? '',
    head: [...t.querySelectorAll('thead th')].map((c) => c.textContent?.trim() ?? ''),
    rows: [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent?.trim() ?? '')),
  }))
}

/** Column index by header text (fails loudly when the column is missing). */
function col(t: TableText, label: string): number {
  const i = t.head.indexOf(label)
  expect(i, `column "${label}" in ${t.caption}`).toBeGreaterThanOrEqual(0)
  return i
}

/** Season → total users from an A6 table. */
function seasonTotals(t: TableText): Record<string, number> {
  const c = col(t, 'Total users')
  return Object.fromEntries(t.rows.map((r) => [r[0], num(r[c])]))
}

const SCOPES = ['All sites', 'Nordic Loop', 'Ridge Trail', 'Valley Path']

/** The numbers compared before saving and after restoring. */
async function readNumbers(page: Page): Promise<Numbers> {
  await settle(page)
  const out: Numbers = {}
  for (const scope of SCOPES) {
    await showScope(page, scope)
    out[`${scope} A6`] = await readTable(page, 'A6')
    // The share-by-site chart compares sites, so only the All sites tab has it.
    await expect(chartCard(page, 'A10')).toHaveCount(scope === 'All sites' ? 1 : 0)
  }
  await showScope(page, 'All sites')
  out['All sites A7'] = await readTable(page, 'A7')
  out['All sites A2'] = await readTable(page, 'A2')
  out['All sites A10'] = await readTable(page, 'A10')
  return out
}

async function download(page: Page, click: () => Promise<void>): Promise<{ name: string; bytes: Uint8Array }> {
  const [d] = await Promise.all([page.waitForEvent('download'), click()])
  const path = await d.path()
  return { name: d.suggestedFilename(), bytes: new Uint8Array(readFileSync(path)) }
}

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04

test('synthetic data → combine → exclude → season → exports → restore → same numbers', async ({ page, context, baseURL }) => {
  test.setTimeout(180_000)
  const origin = new URL(baseURL ?? 'http://localhost:4173').origin

  /* ---- Request recording, console errors, unexpected dialogs ---- */
  // Kept in an object: it changes inside callbacks, so a plain variable would be narrowed by TypeScript.
  const state: { phase: Phase } = { phase: 'loading' }
  const requests: { url: string; phase: Phase }[] = []
  context.on('request', (r) => requests.push({ url: r.url(), phase: state.phase }))
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(`${d.type()}: ${d.message()}`)
    void d.dismiss()
  })

  /** The initial load is over once the network has been idle (the engine worker script loads with the page). */
  const markLoaded = async () => {
    await page.waitForLoadState('networkidle')
    let n = -1
    while (n !== requests.length) {
      n = requests.length
      await page.waitForTimeout(500)
    }
    state.phase = 'ready'
  }

  await page.goto('/')
  await markLoaded()
  await expect(page.getByRole('heading', { name: 'See how your trails are used' })).toBeVisible()

  /* ---- Synthetic example data ---- */
  await page.getByRole('button', { name: 'Try with synthetic example data' }).click()
  await expect(page.locator('#report')).toBeVisible()
  await settle(page)
  await expect(notice(page, 'Added 2 files')).toBeVisible()

  /* ---- Missing days: open from the All-sites coverage table (the sample's logging gap) ---- */
  const report = page.locator('#report')
  const missing = report.locator('section.missing')
  await expect(missing.getByRole('button', { name: 'Show' })).toHaveAttribute('aria-expanded', 'false')
  await report.getByRole('button', { name: /show missing days for Valley Path, 2023$/ }).click()
  await expect(missing.getByRole('heading', { name: 'Missing days' })).toBeFocused()
  await expect(missing.getByLabel('Site')).toHaveValue('Valley Path')
  await expect(missing.getByLabel('Year')).toHaveValue('2023')
  await expect(missing.locator('.missing-summary')).toContainText('Of 365 days, 14 days have no data.')
  await expect(missing.locator('.missing-table tbody tr')).toHaveText([/^Aug 5–18, 2023\s*14\s*No data$/])
  await expect(missing.locator('.missing-day.is-none')).toHaveCount(14)
  // The last download ends Jun 2, 2025 at 09:00: a partial day, then the days after the latest data.
  await missing.getByLabel('Year').selectOption('2025')
  await expect(missing.locator('.missing-table tbody tr')).toHaveText([/^Jun 2, 2025\s*1\s*9 of 24 hours recorded$/])
  await expect(missing.locator('.missing-summary')).toContainText('after the latest date in your data')
  await missing.getByRole('button', { name: 'Hide' }).click()
  await expect(missing.locator('.missing-cal')).toHaveCount(0)

  /* ---- Sites: combine "Ridge Trial" into "Ridge Trail" ---- */
  const sites = page.locator('#step-sites')
  await sites.getByRole('button', { name: 'Combine into “Ridge Trail”' }).click()
  await expect(sites.getByText('Combined “Ridge Trial” into “Ridge Trail”', { exact: false })).toBeVisible()
  await expect(sites.getByLabel('Site for Ridge Trial')).toHaveValue('Ridge Trail')
  await settle(page)
  await expect(page.locator('#report').getByRole('tab')).toHaveText(SCOPES)

  /* ---- Sites: remove "Valley Path" (Undo), remove it again and restore it from the list ---- */
  await showScope(page, 'All sites')
  const allTotalsWithValley = seasonTotals(await readTable(page, 'A6'))
  const removedList = sites.locator('.removed-sites')
  await sites.getByRole('button', { name: 'Remove “Valley Path” from the results' }).click()
  const removedStatus = sites.locator('.sites-status')
  await expect(removedStatus).toContainText('Removed “Valley Path” from the results.')
  await expect(removedStatus).toBeFocused()
  await expect(sites.locator('.removed-site')).toHaveText([/^Valley Path.*Restore$/])
  await expect(sites.getByLabel('Site for Valley Path')).toHaveValue('Valley Path')
  await expect(sites.getByLabel('Site for Valley Path').locator('option:checked')).toHaveText('Valley Path (removed)')
  await settle(page)
  await expect(page.locator('#report').getByRole('tab')).toHaveText(SCOPES.filter((s) => s !== 'Valley Path'))
  await showScope(page, 'All sites')
  await expect(page.locator('#report')).toContainText('Removed from every result (by your choice in Sites): Valley Path.')
  const withoutValley = seasonTotals(await readTable(page, 'A6'))
  for (const year of Object.keys(allTotalsWithValley)) expect(withoutValley[year]).toBeLessThan(allTotalsWithValley[year])

  await removedStatus.getByRole('button', { name: 'Undo' }).click()
  await expect(removedStatus).toContainText('Restored “Valley Path”.')
  await expect(removedList).toHaveCount(0)
  await settle(page)
  await expect(page.locator('#report').getByRole('tab')).toHaveText(SCOPES)

  await sites.getByRole('button', { name: 'Remove “Valley Path” from the results' }).click()
  await sites.getByRole('button', { name: 'Restore “Valley Path” to the results' }).click()
  await expect(removedStatus).toContainText('Restored “Valley Path”.')
  await settle(page)
  await expect(page.locator('#report').getByRole('tab')).toHaveText(SCOPES)
  await showScope(page, 'All sites')
  expect(seasonTotals(await readTable(page, 'A6'))).toEqual(allTotalsWithValley)

  /* ---- Exclusions: exclude the suggested day; Nordic Loop's year total drops by exactly the users removed ---- */
  await showScope(page, 'Nordic Loop')
  const beforeExclusion = seasonTotals(await readTable(page, 'A6'))
  const exclusions = page.locator('#step-exclusions')
  const suggestion = exclusions.locator('.exc-sugg').first()
  await expect(suggestion).toContainText('Nordic Loop')
  await expect(suggestion).toContainText('Jan 14, 2024')
  // A small chart of users per hour that day, against a typical day nearby, sits to the right of the text without
  // making the row taller (SPEC §7.4). The sample's malfunction (02:00–06:00, src/lib/sample.ts) is the busiest hour.
  await suggestion.scrollIntoViewIfNeeded()
  const side = suggestion.locator('.exc-sugg-side')
  await expect(side.locator('canvas').first()).toBeVisible()
  await expect(side.locator('.exc-legend')).toContainText('Typical day')
  await expect(side.getByRole('img')).toHaveAttribute('aria-label', /^Users per hour at Nordic Loop, Jan 14, 2024\. Busiest hour 0[2-5]:00/)
  await expect(suggestion.getByRole('button', { name: /table/i })).toHaveCount(0)
  const sideBox = (await side.boundingBox())!
  const reasonBox = (await suggestion.locator('.exc-sugg-reason').boundingBox())!
  const textTop = (await suggestion.locator('.exc-sugg-head').boundingBox())!.y
  const actionsBox = (await suggestion.locator('.exc-sugg-actions').boundingBox())!
  expect(sideBox.x).toBeGreaterThanOrEqual(reasonBox.x + reasonBox.width)
  expect(sideBox.y + sideBox.height).toBeLessThanOrEqual(actionsBox.y + actionsBox.height + 1)
  expect(sideBox.y).toBeGreaterThanOrEqual(textTop - 1)
  // Ignore moves it to the (collapsed) Ignored suggestions; Restore there brings it back for review.
  await suggestion.getByRole('button', { name: 'Ignore', exact: true }).click()
  await expect(exclusions.locator('.exc-sugg')).toHaveCount(0)
  const ignoredHeading = exclusions.getByRole('heading', { name: /^Ignored suggestions/ })
  await expect(ignoredHeading).toHaveText('Ignored suggestions 1')
  await expect(ignoredHeading).toBeFocused()
  const ignoredSection = exclusions.getByRole('region', { name: /^Ignored suggestions/ })
  await ignoredSection.getByRole('button', { name: 'Show', exact: true }).click()
  const ignoredItem = ignoredSection.locator('.exc-sugg')
  await expect(ignoredItem).toHaveCount(1)
  await expect(ignoredItem).toContainText('Nordic Loop')
  await expect(ignoredItem).toContainText('Jan 14, 2024')
  // Ignored suggestions keep their hourly chart, so they can be judged again.
  await expect(ignoredItem.locator('.exc-sugg-side canvas').first()).toBeVisible()
  await expect(ignoredItem.locator('.exc-sugg-side').getByRole('img')).toHaveAttribute('aria-label', /^Users per hour at Nordic Loop, Jan 14, 2024\./)
  await ignoredItem.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(ignoredHeading).toHaveCount(0)
  await expect(exclusions.locator('.exc-sugg')).toHaveCount(1)
  await expect(exclusions.getByRole('heading', { name: /^Suggested exclusions/ })).toBeFocused()
  // Exclude from the ignored list (the list stays open); deleting that exclusion offers it for review again.
  const item = exclusions.locator('.exc-item')
  await suggestion.getByRole('button', { name: 'Ignore', exact: true }).click()
  await ignoredItem.getByRole('button', { name: 'Exclude', exact: true }).click()
  await expect(ignoredHeading).toHaveCount(0)
  await expect(item).toHaveCount(1)
  await expect(item).toContainText('Suggested')
  await expect(exclusions.getByRole('heading', { name: /^Excluded ranges/ })).toBeFocused()
  await item.getByRole('button', { name: 'Delete', exact: true }).click()
  await item.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(item).toHaveCount(0)
  await expect(exclusions.locator('.exc-sugg')).toHaveCount(1)
  await expect(ignoredHeading).toHaveCount(0)
  await settle(page)
  await suggestion.getByRole('button', { name: 'Exclude', exact: true }).click()
  await expect(item).toHaveCount(1)
  await expect(item).toContainText('Suggested')
  await expect(item).toContainText(/[\d,]+ users removed/)
  await expect(exclusions.locator('.exc-sugg')).toHaveCount(0)
  await settle(page)
  const removed = num(/([\d,]+) users removed/.exec((await item.textContent()) ?? '')?.[1] ?? 'NaN')
  expect(removed).toBeGreaterThan(0)
  await expect.poll(async () => seasonTotals(await readTable(page, 'A6'))['2024']).toBe(beforeExclusion['2024'] - removed)
  const afterExclusion = seasonTotals(await readTable(page, 'A6'))
  for (const year of ['2022', '2023', '2025']) expect(afterExclusion[year]).toBe(beforeExclusion[year])

  /* ---- Season: winter ---- */
  const season = page.locator('#step-season')
  await season.getByText('Winter Nov–May', { exact: true }).click()
  await expect(season.getByText('Season 2024–25 runs Nov 1, 2024 – May 31, 2025.')).toBeVisible()
  await settle(page)
  await expect(page.locator('.topbar-dirty')).toBeVisible()

  /* ---- Report numbers ---- */
  const before = await readNumbers(page)
  const allTotals = seasonTotals(before['All sites A6'])
  expect(Object.keys(allTotals)).toEqual(['2022–23', '2023–24', '2024–25'])
  // All sites totals are the sum of the site totals (SPEC §6.3).
  for (const s of Object.keys(allTotals)) {
    const sum = SCOPES.slice(1).reduce((acc, scope) => acc + seasonTotals(before[`${scope} A6`])[s], 0)
    expect(allTotals[s], `All sites ${s}`).toBe(sum)
  }
  // The excluded day leaves Nordic Loop's 2023–24 coverage just under 100%, never shown as "100%".
  const nordic = before['Nordic Loop A6']
  const nordicRow = nordic.rows.find((r) => r[0] === '2023–24')
  expect(nordicRow?.[col(nordic, 'Coverage')]).toMatch(/^99\.\d+%$/)
  expect(before['All sites A7'].rows.map((r) => r[0])).toEqual(['2023–24 vs 2022–23', '2024–25 vs 2023–24'])
  expect(before['All sites A2'].rows.map((r) => r[0])).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])
  // Share by site: one row per site, then All sites; each season's users are the A6 totals, and All sites is 100%.
  const share = before['All sites A10']
  expect(share.rows.map((r) => r[0])).toEqual([...SCOPES.slice(1), 'All sites'])
  for (const s of Object.keys(allTotals)) {
    const users = col(share, `${s}: users`)
    for (const scope of SCOPES.slice(1)) {
      expect(num(share.rows.find((r) => r[0] === scope)![users]), `${scope} ${s} share-by-site users`).toBe(seasonTotals(before[`${scope} A6`])[s])
    }
    const allRow = share.rows.find((r) => r[0] === 'All sites')!
    expect(num(allRow[users])).toBe(allTotals[s])
    expect(allRow[col(share, `${s}: share`)]).toBe('100.0%')
  }

  /* ---- Spreadsheet (.xlsx) ---- */
  await page.locator('#report').getByRole('button', { name: 'Spreadsheet (.xlsx)' }).click()
  const xlsxDialog = page.locator('dialog[open]')
  await expect(xlsxDialog.getByRole('heading', { name: 'Download the spreadsheet' })).toBeVisible()
  const xlsx = await download(page, () => xlsxDialog.getByRole('button', { name: 'Download spreadsheet (.xlsx)' }).click())
  expect(xlsx.name).toMatch(/^trail-counts-report-\d{4}-\d{2}-\d{2}\.xlsx$/)
  expect(isZip(xlsx.bytes)).toBe(true)
  const book = unzipSync(xlsx.bytes)
  expect(Object.keys(book)).toContain('xl/workbook.xml')
  const sheetNames = [...strFromU8(book['xl/workbook.xml']).matchAll(/<sheet\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1])
  expect(sheetNames).toEqual(expect.arrayContaining(SEASON_SHEETS))
  expect(sheetNames).toContain('Hourly data') // on by default below 300,000 rows
  // The All-sites season totals on screen are in the workbook as (unrounded) numbers.
  const sheetXml = Object.entries(book)
    .filter(([p]) => p.startsWith('xl/worksheets/'))
    .map(([, b]) => strFromU8(b))
    .join('\n')
  for (const total of Object.values(allTotals)) expect(sheetXml).toContain(`<v>${total}</v>`)
  await expect(page.locator('dialog[open]')).toHaveCount(0)

  /* ---- Save project ---- */
  const project = await download(page, () => page.locator('.topbar').getByRole('button', { name: 'Save project' }).click())
  expect(project.name).toMatch(/^trail-counts-project-\d{4}-\d{2}-\d{2}\.zip$/)
  expect(isZip(project.bytes)).toBe(true)
  const zip = unzipSync(project.bytes)
  expect(Object.keys(zip).sort()).toEqual(['README.txt', 'config.json', ...SAMPLE.map((f) => `data/${f.name}`)].sort())
  for (const f of SAMPLE) expect(strFromU8(zip[`data/${f.name}`])).toBe(f.text)
  const config = JSON.parse(strFromU8(zip['config.json']))
  expect(config.format).toBe('trail-counter-analysis-project')
  expect(config.season.preset).toBe('winter')
  expect(config.siteAliases).toEqual({ 'Ridge Trial': 'Ridge Trail' })
  expect(config.exclusions).toHaveLength(1)
  expect(config.exclusions[0]).toMatchObject({
    appliesTo: { kind: 'site', name: 'Nordic Loop' },
    start: '2024-01-14T00:00',
    end: '2024-01-15T00:00',
    source: 'suggestion',
  })
  expect(config.knownCounterNames).toEqual(expect.arrayContaining(['Nordic Loop', 'Ridge Trail', 'Ridge Trial', 'Valley Path']))
  await expect(page.locator('.topbar-saved')).toBeVisible()
  await expect(page.locator('.topbar-dirty')).toHaveCount(0)

  /* ---- Reload (nothing unsaved, so no leave-page prompt) ---- */
  state.phase = 'loading'
  await page.reload()
  await markLoaded()
  await expect(page.getByRole('heading', { name: 'See how your trails are used' })).toBeVisible()

  /* ---- Restore the project zip ---- */
  await page.getByTestId('file-input').first().setInputFiles({ name: project.name, mimeType: 'application/zip', buffer: Buffer.from(project.bytes) })
  await expect(notice(page, /^Project restored \(saved /)).toBeVisible()
  await expect(page.locator('#step-season')).toContainText('Winter (Nov 1 – May 31)')
  await expect(page.locator('#step-sites')).toContainText('3 sites · 1 combined')
  await expect(page.locator('#step-exclusions')).toContainText('1 exclusion')
  await expect(page.locator('.topbar-dirty')).toHaveCount(0)
  const restored = await readNumbers(page)
  expect(restored).toEqual(before)

  /* ---- Add a demo file again: duplicate feedback, nothing changes ---- */
  const again = SAMPLE[1]
  await page.getByTestId('file-input').first().setInputFiles({ name: again.name, mimeType: 'text/plain', buffer: Buffer.from(again.text) })
  await expect(notice(page, 'A file was already loaded')).toBeVisible()
  await expect(page.getByText(`${again.name} is already loaded, so it was skipped.`)).toBeVisible()
  await expect(page.locator('.topbar-dirty')).toHaveCount(0)
  expect(await readNumbers(page)).toEqual(before)

  /* ---- Privacy, console, dialogs ---- */
  // The recorder works, and the engine worker's script was fetched during the initial load, not later.
  const loadUrls = requests.filter((r) => r.phase === 'loading').map((r) => r.url)
  expect(loadUrls).toContain(`${origin}/`)
  expect(loadUrls.some((u) => /\/assets\/worker-[\w-]+\.js$/.test(u))).toBe(true)
  const crossOrigin = requests.filter((r) => !r.url.startsWith(`${origin}/`))
  expect(crossOrigin, 'cross-origin requests').toEqual([])
  const afterLoad = requests.filter((r) => r.phase === 'ready')
  expect(afterLoad, 'requests after the initial load').toEqual([])
  expect(errors).toEqual([])
  expect(dialogs).toEqual([])
})

test('footer: contact, privacy policy and GitHub links', async ({ page }) => {
  await page.goto('/')
  const links = page.getByRole('navigation', { name: 'Footer links' })
  await expect(links.getByRole('listitem')).toHaveText(['Contact', 'Privacy policy', /^GitHub/])
  await expect(links.getByRole('link', { name: 'Contact' })).toHaveAttribute('href', 'mailto:jesse@jessecrocker.com')
  const github = links.getByRole('link', { name: 'GitHub (opens in a new tab)' })
  await expect(github).toHaveAttribute('href', 'https://github.com/JesseCrocker/TrailCount')
  await expect(github).toHaveAttribute('target', '_blank')

  // The policy opens in place (no navigation), starts on Close, and Esc returns focus to the footer.
  const open = links.getByRole('button', { name: 'Privacy policy' })
  await open.click()
  const policy = page.getByRole('dialog', { name: 'Privacy policy' })
  await expect(policy).toBeVisible()
  await expect(policy).toContainText('This tool does not collect or store any data.')
  await expect(policy.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(policy).toBeHidden()
  await expect(open).toBeFocused()
  await open.click()
  await policy.getByRole('button', { name: 'Close' }).click()
  await expect(policy).toBeHidden()
  expect(page.url()).toMatch(/\/$/)

  // With unsaved changes, the email links don't trigger the "Leave site?" prompt, and the loaded data stays.
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.type())
    void d.dismiss()
  })
  await page.getByRole('button', { name: 'Try with synthetic example data' }).click()
  await expect(page.locator('.topbar-dirty')).toBeVisible()
  await links.getByRole('link', { name: 'Contact' }).click()
  await open.click()
  await policy.getByRole('link', { name: 'jesse@jessecrocker.com' }).click()
  await policy.getByRole('button', { name: 'Close' }).click()
  await page.waitForTimeout(300)
  expect(dialogs).toEqual([])
  await expect(page.locator('#report')).toBeVisible()
  expect(page.url()).toMatch(/\/$/)
})
