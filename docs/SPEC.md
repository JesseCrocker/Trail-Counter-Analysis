# TrailCount — Design Spec

Status: v2 (2026-12-06). v1 was revised after four independent reviews
(methodology, data edge cases, UX, terms compliance).

This is a static, client-side single-page web app. A user loads the text files
their trail counters produce (one file can hold several counters/sites). They
configure how sites are cleaned up and combined, then get charts, tables and
downloadable spreadsheets. A **project zip** (raw files + `config.json`) lets
them pick up later and add newly downloaded files.

Requirements source: [REQUIREMENTS.md](REQUIREMENTS.md).

---

## 1. Constraints

### 1.1 Manufacturer terms

This is a risk-based design posture, not legal advice. We comply **as if the
developer and every user were bound by all of the reviewed documents**.

Documents reviewed 2026-12-06, cited by title and version token. URLs are omitted on purpose; see the hyperlink rule.

| Document | Version |
|---|---|
| DataNet Terms and Conditions of Use | v=220126 |
| Terms and Conditions of Sale | v=241107 |
| Website Terms of Use | v=190724 |
| Privacy Policy | v=190724 |
| DataNet Security | v=190724 (dated 2019-07-23) |
| Technical Support Policy | v=260423 (nothing relevant) |

Re-check these versions before every public release and update this table if any have changed.

| Rule for this project | Source (paraphrased) | Binds | Status |
|---|---|---|---|
| **No hyperlinks** to the manufacturer's website anywhere: UI, README, docs, generated files, issues/PRs. Don't write their bare domain in Markdown either, since hosts auto-link it. | Website Terms: no links without written consent | site visitors | Required |
| **No copying** of manufacturer text, images, icons, manuals, web pages or legal documents into the repo or the app. Summarise in our own words only. No PDFs, text extracts or screenshots committed or attached to issues. | Website Terms: content may not be copied or reposted | site visitors | Required |
| **No DataNet access** for building, copying, comparing or benchmarking. DataNet is never a test oracle, reference implementation or point of comparison. Every expected value in tests is computed by hand or by an independent script from raw counter files and the definitions in §5–6. The UI and docs never invite users to reconcile results with DataNet, and never describe this project as an alternative to it. Contributors who hold DataNet licences don't access DataNet for anything related to this project. | DataNet T&C §2.0: no access to build competing or similar products or to copy features/graphics; no access for monitoring, benchmarking or competitive purposes | DataNet licensees | Required |
| **No DataNet formats.** Only raw counter/dock text files are read. Reports or processed exports produced by DataNet are out of scope (§10). | DataNet T&C §2.0: no derivative works of DataNet Content | DataNet licensees | Required |
| **Never modify devices.** The app never talks to counters or docks, never writes files meant to be loaded onto a device, and never alters firmware or settings. It only reads exported text files. | Terms of Sale §12.0: no modifying/adapting/improving the Products | buyers | Required for buyers; prudent for the app |
| **Descriptive use of marks only.** "TRAFx" appears only in (a) the disclaimer (footer, spreadsheet About sheet, README, project-zip README.txt) and (b) one descriptive sentence: "Reads the text files exported from TRAFx trail counters." It never appears in the product name, page title, meta/OG tags, favicon, repo/package/domain names, default filenames, config format id, chart/sheet titles or code identifiers. "DataNet" is never named in the UI. No logos or trade dress. The tool is always "an independent analyser of exported text files", never an add-on, plugin, upgrade, extension, improvement or alternative. | DataNet T&C §5.0: no licence to use marks; Terms of Sale §12.0 | — | Prudent |
| **User data is displayed as data.** Showing values from the user's own files (file names, counter names, header values) is allowed. | — | — | Allowed |
| Firmware/dock banner lines are kept byte-for-byte in the project zip, but are never interpreted, echoed in charts/spreadsheets/UI, or matched by their content in code. Opaque strings (`Fx:`, `Sets:`, dock `G4 Dock:_…`, the 4th data field) are not decoded or displayed. | — | — | Prudent |
| No file the project authors (source, fixtures, bundled sample, docs, test names) contains the manufacturer's domain, its firmware copyright banner, or real device serials. | Website Terms; trade dress | — | Prudent |

No reviewed clause restricts reading the exported text format, documenting
its structure, or keeping the user's raw files in the project zip. No reviewed
clause claims ownership of data in exported counter files.

**Provenance.** Features come only from REQUIREMENTS.md and from the structure
of the user's own data file. The user is asked to confirm, and this spec
records, that the requirements were not compiled from DataNet screens and that
none of these features was submitted to the manufacturer as feedback. See
CONTRIBUTING.md for the ongoing rule. Standard analytic vocabulary (users per
hour, day of week, user days, season) and the user's own wording are fine.

**Disclaimer** (footer on every screen, spreadsheet About sheet, README, project-zip README.txt):

> Independent open-source tool (MIT licence). Not affiliated with, endorsed by,
> or supported by TRAFx Research Ltd. TRAFx is a trademark of its owner, used
> here only to describe file compatibility. Figures are calculated by this tool
> from your files using the methods described in it; they are not produced or
> verified by the counter manufacturer. Provided without warranty. Your files
> are processed entirely in your browser and never uploaded.

### 1.2 Privacy and hosting
- Static build (`vite build`) with relative `base`, hostable anywhere. Production is GitHub Pages at
  `https://trailcount.net`, deployed by `.github/workflows/deploy.yml` on every push to `main` (i.e. every merged PR).
  GitHub Pages can't set response headers, so the CSP is a meta tag (below), with two gaps: there is no
  `frame-ancestors`, and the analysis worker, which loads from its own URL and so takes its CSP from its own
  (header-less) response, is not covered by the meta tag. The worker's no-network guarantee rests on the code and on
  the E2E request check below.
- The site must be served over **HTTPS** (Settings → Pages → Enforce HTTPS). File hashing uses Web Crypto
  (`crypto.subtle`), which browsers only provide in a secure context, so over plain `http://` no file can be loaded.
- **No network requests after the page loads.** No analytics, error reporting, remote fonts, CDNs, service workers or update checks. The synthetic sample is generated in code, not fetched.
- The production build includes a **CSP** meta tag (added by a build-only Vite plugin, so dev HMR still works):
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'none'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'`.
  Any loosening has to be justified here.
- `localStorage` holds UI conveniences only (theme), never data. No cookies.
- README privacy note: the static host may log standard request data (IP address, browser) when the page loads. Files are never sent anywhere.
- Footer links: **Contact** (a `mailto:` link), **Privacy policy** and **GitHub** (the source repository, opened in a new tab so the page and its loaded files stay open). The privacy policy is an in-page dialog, not a separate page, for the same reason. It says no data is collected or stored: files stay in the browser, there are no cookies, analytics or requests after load, only the theme choice is remembered (on the user's device), and the host may log standard request data. The links load nothing until clicked.
- E2E test: record every request and fail on any cross-origin request, or on any request at all after the initial load, through the whole flow.

### 1.3 Real data
The user's real counter files are **never committed** (`sample-data/` is git-ignored).
Tests that use a real file run only if it exists locally (`describe.skipIf`).
Committed fixtures are synthetic: they are built by seeded generators in the repo,
use invented names, serials and counts, and use neutral placeholder banner lines.

---

## 2. Input format and parsing

### 2.1 Observed structure (placeholders, not real values)

Every value below is invented; only the line shapes and labels the parser relies on are real.

```
>>>>>>~~~~~~~~~~~~~~~~~~~~~~~~~~~~~          <- log wrapper open
G4 Dock:_<opaque>                            <- opaque dock string (ignore, never reproduced)
=DOCK TIME (yy-mm-dd hh:mm):24-10-30 09:12:44   <- downloadStartedAt
Counter log start
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
System check...
<firmware banner line>                       <- ignore (never matched by content)
<manufacturer line>                          <- ignore
Fx:...                                       <- opaque (ignore)
Sets:...                                     <- opaque (ignore)
  *Serial Number  :AB12Cd                    <- per-counter device serial
  *Counter name   :Example Trail             <- site name, right-padded
  *Mode           :<mode text>
  *Batt. voltage  :<n.n>
  *Stored records :00962                     <- = data rows + 2 in complete logs
=TIME (yy-mm-dd hh:mm):24-10-30,09:13:02     <- counter clock at download (may be reset/garbage, e.g. 00-00-00)
=START(yy-mm-dd hh:mm):24-10-30,10:00        <- logging start setting
PERIOD (1/24/0=Timestamps) :001              <- 1 hourly, 24 daily, 0 timestamp per detection
DELAY ...                  :<nnn>            <- ignore
24-10-30,10:00,00012,00000                   <- yy-mm-dd,hh:mm,count,field4
...
END OF DATA
  -close data file
  -then check it
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
G4 Dock:_...
=DOCK TIME (yy-mm-dd hh:mm):25-03-14 16:05:31   <- downloadedAt
Counter log end
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~<<<<<<          <- log wrapper close
```

Other observed facts:
- A log can be empty (`Did not reach START` / `-no data collected`).
- A counter that was never configured keeps its default counter name, `FRESH FROM FACTORY` (§2.7).
- A dock trailer follows the logs (`Dock: …`, `Stored counter logs :<n>`, its own banner and `=DOCK TIME`, a menu). It's ignored.
- The sample holds 4 logs and 3 sites (one site appears twice, once empty).
- Hourly logs emit explicit zero rows. Only complete hours are emitted: the last row is the hour before the download.
- Files are ASCII, with CR, CRLF or LF line endings, possibly mixed. Split on `/\r\n|\r|\n/`. Decode as UTF-8, falling back to latin1 if decoding fails. Remove NUL characters after decoding: some terminal programs insert stray NUL bytes when saving a dock download (seen after the `:` of values in the dock's menu screen). Left in, they would end up in counter names or stop header and data rows from being read. The file itself is kept byte-for-byte, so its sha256 doesn't change.

### 2.2 Log splitting (state machine)
- **Open** a log, when none is open, at: `>>>>>>`, `Counter log start`, `System check...`, or any header line (`*Serial Number`, `*Counter name`, `Sets:`, `=START`, `PERIOD`).
- If the open log has already passed its data phase (it has data rows, `END OF DATA`, `-no data collected`, or `Counter log end`), any of those markers **closes it and opens a new one**. Otherwise, inside an open log, they don't start a new log.
- **Close** at `<<<<<<`, `Counter log end`, a dock trailer line (`Dock:` at line start, `Stored counter logs`, `++ ENTER COMMAND`), or EOF.
- `downloadStartedAt` = the `=DOCK TIME` between the wrapper open and `Counter log start`. `downloadedAt` = the last `=DOCK TIME` after the data phase, before the log closes. `=DOCK TIME` lines outside any log are ignored.
- Lines that aren't a recognised marker, header field or data row are ignored.
- Drop "logs" with no name, no serial, no rows and no `no data collected`, since these are wrapper noise.
- Drop factory-default logs with no rows (§2.7).

### 2.3 Header fields (anchored, case-insensitive)
- `^\s*\*Serial Number\s*:\s*(\S.*?)\s*$` → `serial`. **This is the only device identifier.** Banner/dock `S/N…` values are never used.
- `^\s*\*Counter name\s*:(.*)$` → `rawName`: trim, collapse internal whitespace runs to one space. If empty or missing: `Unnamed <serial>`, or `<file name> #<log index+1>` if there's no serial, with a warning.
- `^\s*\*Mode\s*:\s*(.*?)\s*$` → `mode`. `^\s*\*Stored records\s*:\s*(\d+)` → `storedRecords`.
- `^\s*=START\s*\([^)]*\)\s*:\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})` → `startSetting` (invalid date → null).
- `^\s*=DOCK TIME\s*\([^)]*\)\s*:\s*(\d{2})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?` → dock times.
- `^\s*=TIME\s*\([^)]*\)\s*:\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?` → `counterClockAtDownload`.
- `^\s*PERIOD\b[^:]*:\s*(\d+)` → `period`.
- Two-digit years map to `2000 + yy`. A dock or counter time with month 00, an invalid date, or a year before 2005 is **not sane** and is treated as missing.

### 2.4 Data rows
- Regex: `^\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:,\s*(\d+))?\s*(?:,\s*(\d+))?\s*$`.
- For PERIOD 1 and 24 the count field (group 7) is **required**. A row without it is invalid.
- Invalid calendar dates or times are skipped and reported.
- Non-zero minutes in PERIOD 1/24 rows are floored to the hour, with one warning per log.
- Duplicate bin start inside one log: keep the first, with one grouped warning. Non-monotonic order: sort, with one warning.
- The 4th field is parsed and ignored.

### 2.5 PERIOD semantics
- `1`: hourly bins, `binHours = 1`.
- `24`: daily bins, `binHours = 24`. A bin counts toward the **date of its start** for day, weekday, week, month and season. If the start isn't 00:00, say so in a warning. Excluded from hour-of-day analyses (A1, A8), with a visible note.
- `n > 0` with `24 % n === 0` (2, 3, 4, 6, 8, 12): `binHours = n`. Excluded from A1/A8. Other values of `n`: the log is rejected with an error.
- Missing PERIOD: infer it from the most common gap between consecutive rows (1 h → 1, 24 h → 24, irregular/sub-hour → 0), with a warning.
- Declared PERIOD: warn if more than 5% of consecutive gaps disagree with it, ignoring gaps that are multiples of the period (those are logging gaps).
- `0` (timestamps, **experimental**, no real sample available): each row is one detection with count 1. Warn once if a trailing numeric field is present and ≠ 1. Detections are binned into hours.
  - Window start = max(startSetting floored to the hour, first detection's hour) if START is sane, otherwise the first detection's hour.
  - Window end (exclusive) = floor-hour(counterClockAtDownload) if that is sane and within 24 h of a sane `downloadedAt`/`downloadStartedAt`, otherwise last detection's hour + 1 h.
  - Hours in the window with no detections are explicit zeros. Detections outside the window are dropped with a grouped warning that names the reason: before the start time set on the counter, or in the last, incomplete hour before the download (left out so that hour isn't counted short).
  - Zeros are not filled if the window is longer than 400 days; warn instead.

### 2.6 Sanity and quarantine
- Rows whose **bin start** is before **2005-01-01**, or after a sane `downloadedAt` + 1 h, are **quarantined**: parsed and reported in data quality (count + date range), but kept out of dedupe and every analysis. This removes the phantom seasons a reset clock creates.
- Counter clock checks: if `=TIME` isn't sane, add a note that the counter clock looks reset at download. Rows are still kept if valid. If sane, offset = counterClock − downloadStartedAt; warn when |offset| > 15 min (possible drift or wrong DST setting).
- Truncation check: warn "possibly incomplete download" if a log has rows but no `END OF DATA`, or if `storedRecords` is present and ≠ rows + 2.
- Warnings are **grouped** per (file, log, kind) with a count and the first/last line numbers.
- A file with no recognised logs and no data rows is rejected: "Not a recognised counter file". The message never names manufacturer products. A file whose only logs were dropped factory-default logs (§2.7) is not rejected.

### 2.7 Factory-default logs
A log is a **factory-default log** when its `*Counter name`, normalised as in §2.3 and compared case-insensitively, is exactly `FRESH FROM FACTORY`, the name a counter has until it is configured.
- **No rows** (no data rows at all, readable or not, e.g. `-no data collected`): the log is **dropped without a trace**. It isn't among the file's logs, raises no issues of any kind (empty log, clock, truncation, missing serial…), and takes no log index (indices count kept logs only). So it never appears in counter names, sites, data quality, suggestions or `knownCounterNames`.
- **With rows** (any data row, even if every row is quarantined or unreadable): the log is kept and analysed like any other. Its raw name becomes `FRESH FROM FACTORY (<serial>)`, using the `*Serial Number` value, or stays `FRESH FROM FACTORY` if there is no serial. Every unconfigured counter shares the factory name, so without the serial different counters would be combined into one site, and the default overlap policy (§5 step 6) would drop one counter's data. One info note per log explains this and suggests renaming the site, or combining it with the trail the counter was installed on, under Sites.
- A file whose only logs were dropped is still a recognised counter file. It loads with no counters and no notes, and the file list says "No counter data in this file".

---

## 3. Time model
- Counter timestamps are **naive wall-clock times** in the counter's own clock. That clock is set when the counter is configured and is not adjusted for DST; the About sheet states this.
- Each instant is a number: `Date.UTC(y, m-1, d, h, min)` ms. Only `getUTC*` accessors are used. Local `Date`s are never constructed from data.
- **Never** call `new Date(string)` or `Date.parse`. Config/UI strings are parsed with a regex into `Date.UTC`.
- Every ECharts option sets `useUTC: true`, and every axis/tooltip formatter uses UTC accessors.
- XLSX date cells are written as Excel serials computed from UTC ms (`ms/86400000 + 25569`), with no timezone shift.
- Unit tests run under `TZ=America/Denver` and `TZ=Pacific/Auckland` and must give identical results. The E2E test sets a non-UTC `timezoneId`.

---

## 4. Configuration (`config.json`)

The `format` id predates the TrailCount name. It stays `trail-counter-analysis-project` so that
project zips saved before the rename still load.

```jsonc
{
  "format": "trail-counter-analysis-project",
  "formatVersion": 1,
  "projectName": "Trail counts",
  "savedAt": "2026-12-06T10:15:00",          // local wall time, no zone
  "appVersion": "0.1.0",
  "files": [ { "path": "data/<name>", "originalName": "<name>", "sha256": "<hex>", "size": 174521, "addedAt": "2026-12-06T10:00:00" } ],
  "knownCounterNames": ["Example Trail", "Ridge"],   // raw names present at last save → "New" badge for others
  "siteAliases": { "Exmple Trail": "Example Trail" }, // normalised raw name → site name; single-level; missing = identity
  "sites": {
    "Example Trail": { "halve": false, "includeInAll": true, "deviceOverlap": "one", "notes": "" }
  },
  "exclusions": [
    { "id": "ex_1a2b3c", "appliesTo": { "kind": "site", "name": "Example Trail" },  // kind: all | site | counter
      "start": "2025-02-01T00:00", "end": "2025-02-04T00:00",                     // half-open [start, end), whole hours
      "reason": "Counter knocked over", "source": "manual" }                      // source: manual | suggestion
  ],
  "season": { "preset": "winter", "startMonth": 11, "startDay": 1, "endMonth": 5, "endDay": 31, "weekStart": "season" },
  "dismissedSuggestions": ["merge:Ridge|Ridge Trail", "anomaly:Example Trail:2025-02-27"]
}
```

- **Aliases**: keys are §2.3-normalised raw names, values are final site names (single-level). Rename/merge operations rewrite every alias so it points at a final site name. Aliases for raw names absent from loaded files are kept, so they apply to future files.
- **Sites** (missing entry = defaults): `halve` (×0.5), `includeInAll` (default true), `deviceOverlap` (`"one"` default | `"sum"`; see §5 step 6), `notes`, `removed` (default false; see §5 step 4a). `removed` is written only when true, and a value that is neither `true` nor `false` is read as false with a warning.
- **Exclusions**: half-open `[start, end)` at whole-hour precision. Both are always full `YYYY-MM-DDTHH:mm` with minutes `00`. A bin is excluded if it **overlaps** the range: `binStart < end && binStart + binHours·3.6e6 > start`. `appliesTo.kind`:
  - `all`: every site.
  - `site`: a final site name.
  - `counter`: a normalised raw counter name (one counter within a combined site).
  Excluded bins become **missing data, not zero**.
- **Season**: inclusive month/day window. Presets: `calendar` (Jan 1–Dec 31), `winter` (Nov 1–May 31), `summer` (May 1–Oct 31), and `custom`. If start ≤ end (by month, day) the window lies in one calendar year, labelled `2025`. If start > end it spans New Year, is labelled `2024–25` (en dash), and is keyed by its **start year**.
  - Each boundary is clamped using the leap status of the calendar year that boundary falls in: Feb 29 becomes Feb 28 in non-leap years, for both start and end.
  - Membership is tested by comparing (month, day). Days in the window are computed from the clamped dates.
  - Validation rejects days > days-in-month (Feb 29 is allowed).
- `weekStart`: `season` (7-day blocks from the window start) or `iso` (ISO-8601 weeks, Monday start, numbered by ISO week number).
- Unknown keys are preserved on round-trip. Invalid config produces a readable error and an offer to load only the data files. `formatVersion` drives future migrations.

---

## 5. Processing pipeline (pure functions)

Input: parsed files in **canonical order** (config `files` order, then load order). Output: per-site series, quality issues and suggestions.

1. **Parse** each file (§2). Identical files (same SHA-256) are kept once, with a notice.
2. **Device key** = `serial`, or `name:<aliased site>` if there's no serial (with a warning that dedupe is by site).
3. **Device-level dedupe, before site mapping**: group non-quarantined bins by `(deviceKey, binStart)`.
   - **Value**: when values conflict, the log with the latest sane `downloadedAt` wins. Ties are broken by later file in canonical order, then higher log index. Each conflict is counted in a grouped quality issue.
   - **Name**: the surviving bin takes the raw name (and so the site) of the **earliest-downloaded** log that contains it, because that was the name in force when it was recorded. Order: earliest sane `downloadedAt`, then earlier file, then lower log index. A counter renamed between downloads that weren't erased is therefore not double-counted.
   - Identical overlapping bins are expected (re-downloads) and are counted as "already loaded", not as warnings.
4. **Map** each surviving bin's raw name to its site via `siteAliases`.
   - 4a. **Removed sites** (`removed: true`) are dropped here, after dedupe, so removing a site takes away exactly the bins it showed and every other site is unchanged. Their raw names stay in `RawNameInfo` with their bin counts, so they can be listed and restored. Every quality issue about a removed site is dropped and replaced by one info issue (`removed-site`) giving how much data is left out and over what span. The flag belongs to the site name, so data for that site in files added later is left out too. The counter files themselves are never changed: the project zip keeps them byte-for-byte.
5. **Exclusions** remove bins (all / site / counter), and the removed bins are kept for shading and stats.
6. **Combine devices within a site** for the same `binStart`, which only matters when distinct serials overlap in time. A quality issue "N hours where two counters overlap at site X" is raised either way.
   - `deviceOverlap: "one"` (default, for a misspelling or a replacement counter at the same spot): use the value from the device with the most bins in that site. Ties go to the lexicographically smaller device key.
   - `"sum"` (counters at different spots): sum the values. A site-hour is **covered** only if every device whose active span (its first to last bin) contains that hour has a bin for it. Otherwise the hour is missing, and the partial sum is dropped and counted in quality issues.
7. **Halve**: multiply values by 0.5 for sites with `halve`. Values stay fractional.
8. Output `SiteSeries` (sorted bins `{start, hours, value}`, excluded bins, devices, raw names) plus `RawNameInfo` (per raw name: site, serials, files, first/last, bins, raw total).

### Coverage terms
- A **covered hour** is one inside some kept bin. A daily bin covers 24 hours of its date, an n-hour bin covers n.
- A **complete day** has 24 covered hours (hourly bins) or a daily bin.
- **Days with data**: days with ≥ 1 covered hour.
- **Full-day equivalents** = covered hours / 24. Used **only** for coverage %.

---

## 6. Analyses

### 6.1 Season assignment and status
- Each bin is assigned to the season whose window contains its start date. Bins outside every window are excluded from all analyses, and the UI reports how much was left out per site.
- Season `status`:
  - `in-progress`: the window's last day is after the **dataset's** latest data day (the season is still being collected). A site that stopped recording mid-season is therefore `partial`, not `in-progress`.
  - `partial`: coverage < 90%.
  - `complete` otherwise.
  The status is shown wherever the label appears (legends, axes, tables, export subtitles), e.g. `2024–25 (in progress, 45%)`. Non-complete seasons are drawn lighter or hollow. A displayed coverage never rounds up across 90% or 100% (or down to 0%): one more decimal is shown, floored (`89.9%`, `99.8%`), so "partial" never sits next to "90%".
- **Season colour** slot = `seasonKey mod 8`. This is stable across sessions and datasets, and any 8 consecutive seasons are distinct. Charts with more than 8 seasons show the most recent 8 and say so. Tables always show all seasons.
- **Wording follows the preset**: `calendar` uses "Year", "Users per day of year", "Total user days per year" and "Year-to-year change". Other presets use "Season", "day of season", and so on.

### 6.2 Per-site definitions
Every analysis is available per season, and A1/A2/A8 also for "all seasons combined".

| # | Analysis | Definition |
|---|---|---|
| A1 | **Users per hour of day** | For h = 0..23: avg = Σ value at hour h ÷ number of hourly bins at hour h, **over complete days only** (so Σh A1 = the A2 overall daily mean). The table also gives totals over all hourly bins. Hourly-capable logs only. Axis label: "Hour starting". |
| A2 | **Users per day of week** | For Mon..Sun: **mean** daily total over complete days with that weekday. The table and tooltip also show the **median** and **n**, with a note when n < 4, plus the total over all bins. |
| A3 | **Users per day of year/season** | Daily total per date, with seasons aligned on the x-axis by (month, day) position in season order (Nov 1 … Feb 29 … May 31). A season configured to start on Feb 29 starts on Feb 28 in a non-leap year (§4); that first day takes the window's first position ("02-29"), so it is plotted and tabulated at the season start. Partial days are plotted with hollow markers and "n of 24 h" in the tooltip. Missing days are null (gaps), never 0. |
| A4 | **Users per week** (weeks and months with no data at all have no row; they're gaps, not zeros) | `season` weeks: week k covers window days 7(k−1)+1 … 7k and is labelled by its start date in the first season shown ("Wk of Nov 8"). `iso` weeks: ISO week number, aligned across seasons by number, labelled "W45". Each row: total, days in (window ∩ week), days with data, complete days, and **avg per complete day**. A week is **partial** if complete days < days in (window ∩ week). Partial weeks get hollow markers. |
| A5 | **Users per month** | Same row fields as A4, for months in season order. A window that starts and ends in the same month and spans New Year (e.g. Jul 15 – Jul 14, or Feb 29 – Feb 28) has two rows for that month, its opening and closing parts, first and last (`monthOrder` lists the month twice and rows are keyed by `order`, not by month number). Partial months are drawn lighter/hatched, with "n of N days". The chart has a toggle: **Total** (default) or **Avg per complete day**. |
| A6 | **Total user days per year/season** | Σ users in the season. Also: hours covered, days with data, complete days, days in window, coverage % (full-day equivalents ÷ days in window), and **avg per complete day**. Bars carry a coverage label; bars under 90% are hatched/lighter. Note: "Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing laps, is counted each time." |
| A7 | **Year/season-to-year/season change** | Pairs are season keys that differ by exactly 1 (a gap leaves the season unpaired). **Like-for-like (primary)**: totals restricted to slots covered in both seasons. A slot is a (month, day, hour) when both seasons have hourly bins for that date. It's a (month, day) day-level slot when either season has a non-hourly bin that date, and then both must have a complete day. Feb 29 is excluded. Report Δ, Δ%, overlapping days (≥ 1 overlapping hour) and overlapping full-day equivalents. Shown only when the overlap ≥ 28 full-day equivalents; otherwise "Not enough overlap (n days)". If the overlap is 0: "No overlapping period to compare". **Raw**: Δ and Δ% of A6 totals, with both coverage values. Shown in the chart only when both seasons have ≥ 90% coverage and their coverages differ by ≤ 5 points; otherwise it's table-only, with "not comparable: partial season". Δ% is null when the base is 0. |
| A8 | Hour × weekday heatmap | Avg users per (weekday, hour) over hourly bins on complete days. |
| A9 | Timeline | Daily totals over the whole record (not season-filtered), per site, with excluded spans shaded and suggestions marked. Used on the Exclusions step. |

### 6.3 "All sites" (sites with `includeInAll`)
- A site is **active** in a period if it has ≥ 1 kept bin in it. "Common complete day" = a day complete for every active included site. Sites whose bins are all non-hourly are left out of the A1/A8 completeness test, and the note names them.
- **Totals** (A3–A6, raw A7) = Σ of site totals. Each row carries `sitesActive`, `sitesComplete` and a **partial** flag whenever any active included site is not fully covered in the period. Tooltips/cells show e.g. "2 of 3 sites with full data".
- **Averages** (A1, A2, A4/A5 avg per complete day, A6 avg per complete day, A8): **mean of combined daily (or hourly) values over common complete days**, reporting n = the number of common complete days. If n < 3 **and the sites cover different periods** (at least one active included site has a complete day in the period that is not a common complete day), fall back to **Σ per-site averages** (each site's mean over its own complete days in the period), which needs every active included site to have ≥ 1 complete day; otherwise the average is null. The fallback is flagged "estimated: sites cover different periods" (per row: `estimated: true`).
  - The decision is made **per row**: per weekday for A2 and A8, per week/month/season row for A4–A6, and once per table for A1 (every hour shares the same common days).
  - When every active site's complete days are exactly the common complete days (a single active site, identical coverage, a 1–2 day first or last week, a short dataset), Σ per-site averages equals the common-day mean, so the common-day mean is reported as exact: no fallback, no flag, and A2 keeps its median.
  - A null average is never flagged "estimated" (nothing was estimated). When the fallback was needed but an active site has no complete day, a scope note says the average is left blank for that reason.
  - A2's median for All sites is over common complete days (null on estimated rows).
- **Coverage %** = covered site-hours ÷ (active included sites × hours in window).
- **Like-for-like** (A7) = Σ over sites of each site's like-for-like totals. Overlapping days and full-day equivalents count calendar slots that overlap in at least one site (a union), so the 28-day threshold doesn't grow with the number of sites. An included site with data in either season of the pair but no overlap contributes nothing and is listed.
- A site × season coverage table appears at the top of the All-sites scope and in the spreadsheet.
- Note on the All-sites tab: "All sites is the sum across counters, not unique visitors."
- **A10 Share of users by site** (All-sites tab only, since it compares the sites in the totals): small-multiple pies, one for all seasons combined, then one per season (the most recent 8, as for other charts; with a single season, only that season's pie). Each pie's title is the season label with its status, and under it the whole the pie divides. A toggle chooses the measure:
  - **Total** (default): the site's A6 total ÷ the All-sites total, so a pie's slices add up to the All-sites A6 total.
  - **Avg per complete day**: the site's average users per complete day ÷ the site averages added together. This compares how busy the sites are on days with full data, whatever their coverage. Over all seasons combined, a site's average is the mean over all its complete days (Σ season average × complete days ÷ Σ complete days). A site with no complete day in a period is left out of that pie.
  - All seasons combined sums every season of the All-sites scope. A site's combined coverage = its covered hours ÷ every hour of those seasons, so seasons without its data count as not covered. The All-sites combined coverage = covered site-hours ÷ Σ (active included sites × hours in the season).
  - Each site keeps one colour and one position (alphabetical, clockwise from 12 o'clock) in every pie, using the categorical slots in order. A pie has at most 6 parts. With 7 or more sites with data, the 5 with the most users over all seasons keep their colours and the rest fold into a grey "Other (n sites)" in every pie, whichever measure is shown. Seven coloured slices would put the seventh colour (violet) next to the first (blue) where the pie closes, a pair that fails the palette's colour-vision check. Tables never fold.
  - Under each pie (beside it on a phone, where only one pie fits across), a list names its slices in pie order, each with a colour swatch and its share (name shortened with "…" if it doesn't fit). Nothing is printed on the slices. Identity therefore never rests on colour alone. That matters because a site missing from a pie brings together colours that are not neighbours in the palette order, and up to six colours can't all be told apart by every reader. The list also puts every share into an exported image, which has no tooltip. The legend above names the sites, and the tooltip and table give every value.
  - A caution appears when the coverage of the sites drawn in a pie differs by more than 5 points (sites with data for totals, sites with a complete day for averages). For totals, it says they are not like-for-like and points to Avg per complete day. For averages, it says they come from different days. Notes list the sites in "Other", sites left out of the All-sites totals, sites with no data inside the season dates, and the sites missing from a pie (no data, or no complete day for averages), in that order, so the short notes survive a capped export footnote.
  - Table: one row per site in the All-sites totals, then All sites (for averages, "Site averages added together"). For each period it gives users, share and coverage, or for averages: average per complete day, share and complete days (shown, as 0, for a site with data but no complete day).
  - Empty states: no included site, fewer than two included sites with data inside the season dates ("Needs at least two sites"), and, for averages, no complete day in any period ("No complete days in any season", which suggests Total).

### 6.4 Suggestions (nothing is applied automatically)
- **Unusual high days**: complete days with total > max(5 × median complete-day total, median + 10 × MAD, median + 20), where median/MAD are over the site's other complete days within ±45 days of that day, with at least 14 such days needed.
- **Zero runs**: ≥ 3 consecutive complete days with total 0, where the site's median daily total over the surrounding ±30 days (excluding the run) is ≥ 5.
- **Spike hours**: an hourly value > max(10 × the site's 99th-percentile hourly value, 20).
- A suggestion is left out (from the suggestions to review and from the ignored ones) when exclusions that remove the whole site cover its whole range: Every site, that site, or a counter exclusion on a site that has only that counter.
- Each suggestion has a range, a reason and one-click **Exclude**, which creates an exclusion with `source: "suggestion"` and the reason pre-filled. **Ignore** adds its id to `dismissedSuggestions`. Ignored exclusion suggestions are not lost: while the data still produces them and they aren't left out as above, they are listed as **Ignored suggestions** (§7.4), where **Restore** takes the id out of `dismissedSuggestions` and **Exclude** works as above (and also takes the id out, so deleting that exclusion later offers the suggestion for review again).
- **Hourly view of suggested days**: for each day a high-day or spike-hour suggestion starts on, the engine gives the users in each hour of that day (kept bins after halving; an hour with no hourly record is a gap, not 0) and a **typical day nearby**: for each hour, the median over the site's other days within ±45 days that have all 24 hours recorded hourly, when there are at least 7 such days. Users in daily or multi-hour bins that day are reported as one figure, not split by hour. Zero runs get no hourly view, since every hour in them is 0.
- **Merge suggestions**: pairs of raw names where
  1. the names are equal after case/whitespace/punctuation normalisation, or
  2. the Levenshtein distance is ≤ 2 for names of ≥ 5 chars, **except** names that differ only in digits or in a whole directional/ordinal word (north, south, east, west, upper, lower, inner, outer, left, right, old, new, first/second…), or
  3. the same serial was used under different names (worded "Same device used under two names: combine only if it stayed at the same location").

  Names in a removed site (§5 step 4a) take part in no rule. Rule 2 is suppressed when the two names overlap in time with different serials. Rules 1 and 2 never involve a factory-derived name (`FRESH FROM FACTORY` or `FRESH FROM FACTORY (<serial>)`, §2.7), since it says nothing about where a counter stood. Only rule 3 applies to such a name, which links an unconfigured counter to the name it was given later. Evidence is shown: serials, date ranges, and aligned mini daily sparklines. **Combine** and **Not the same** are offered, and the latter is persisted.

### 6.5 Missing days (per site and season)
- For each site and each season of the analysis in which the site has any record (kept or excluded), every day of the season window gets one status, from the site's covered and excluded hours that day (the per-day hours the coverage % is computed from, §5 "Coverage terms"):
  - **complete**: 24 covered hours (or a daily record);
  - **partial day**: 1–23 covered hours (the rest missing or excluded);
  - **no data**: no record at all;
  - **excluded**: no covered hours, but records removed by exclusions;
  - **after the latest data**: no record, and after the latest record in the data (the last day with any record, kept or excluded, at any site, in or out of season). These are not missing yet, so they are not listed as missing, but coverage still counts them as not covered. They always run to the window's end. A day without records before that last record is a real gap (no data), even in a season that ended before it.
- Days without full data are grouped into chronological ranges: consecutive days with no data, or excluded, form one range; each partial day is its own range with its covered and excluded hours. A no-data range wholly before the site's first kept record, or wholly after its last (over its whole record, not just this season: the dates of "Data from … to …" and the Coverage sheet), says so.
- The site choices are the sites with at least one such season (All sites: also sites left out of the All-sites totals).
- So the days always add up to the coverage shown: coverage = Σ covered hours over the window ÷ (24 × days in the window), complete days = the complete count, days with data = complete + partial days.

---

## 7. UI

### 7.1 Layout and flow
- A sticky top bar holds: app name; editable project name; an "Unsaved changes" indicator; **Save project**; a theme toggle (system/light/dark).
- **Landing (no data)**: three steps ("1 Add counter files or your saved project · 2 Check sites and settings · 3 View and download reports"), a "Returning? Drop your saved project file (.zip) first" line, a privacy note, and "Try with synthetic example data".
- After data loads, the **report is generated immediately with defaults**. Config steps are collapsible cards with one-line summaries ("3 sites · 1 combined · 2 exclusions · Winter season"). They start collapsed after a restore and expanded on a first visit.
- Cards: 1 Data, 2 Sites, 3 Exclusions, 4 Season, then Report. A data-quality panel sits within the Data card, grouped by site and kind, written in plain language with each item's effect ("treated as missing, not zero").
- The layout is responsive down to 360 px. Scope tabs become a select menu at narrow widths or above 6 scopes.
- Accessibility: labelled controls, keyboard operation, visible focus, a table view for every chart, `prefers-reduced-motion` honoured (no chart animation), and dark mode from the palette tokens.

### 7.2 Loading rules
- The drop zone accepts any files and **folders** (`webkitGetAsEntry`), and the picker accepts any file. Type is detected **by content**: zip by magic bytes `PK\x03\x04`, counter text by the parser. Before parsing, a file is rejected as not plain text when more than 5% of its first 64 KiB are control characters other than tab, line feed, form feed, carriage return and the old end-of-file marker `0x1A`. NUL counts like any other control character, so a few stray NUL bytes don't reject a file (§2.1), but UTF-16 text and binary files are rejected. Everything else is rejected per file, shown inline in the file list with a reason and a Remove button (no modal).
- A project zip, or a selection or folder containing `config.json`: find `config.json` at any depth (exactly one; more than one is an error) and resolve `files[].path` relative to it. Ignore `__MACOSX/`, `._*`, `.DS_Store` and `Thumbs.db`. A zip without `config.json` is unpacked and its counter files are loaded.
- In one selection, process **the project first**, then counter files, whatever the selection order. More than one project in a selection is rejected with a message.
- Restore with nothing loaded, or when the current config is still all defaults: adopt the project config, and merge any already-loaded files into it (dedupe by sha256), with a notice. Restore when a non-default config is open: show a dialog with "Open this project (replaces current settings and files)" or "Add its data files only".
- Files are loaded in `config.files` order. A listed file that is missing or whose sha256 doesn't match gives a warning and loading continues.
- After a restore, show a banner: "Project restored (saved 3 Apr 2025): 4 files, 3 sites, data through 1 Apr 2025. Next: add the new files from your counters." The drop zone is focused.
- **Per added file summary**: "N new hours, M already loaded (identical), K conflicting (newer download kept)", plus how each site's date range grew. The counts compare the file with everything loaded before it, even when the file is listed in the project's `config.files` (for example a project file removed and added back).
- **Project and new counter files in one selection** behave exactly like the two-step flow: the project's files are restored and computed first, then the new files are added and summarised against them (with each site's date-range growth). Once new files have been added, the "Project restored" banner is replaced by the per-file summary. If the extra files were all already loaded, the banner describes the project alone.
- Adopting a project drops notices about the previous session's files ("Added …", save reminder, "Saved …"). The session is clean after an adopt unless already-loaded files that the project doesn't contain were kept ("Files you had already loaded were kept"), in which case it is unsaved and the save reminder is shown.
- Raw names not in `knownCounterNames` get a **New** badge in Sites, are checked against merge suggestions first, and trigger a "New counter names found: review sites" notice on the Report until dismissed.
- After the first files load, and after files are added to a restored project, show: "This app doesn't store your data. Save the project file to continue next time." It stays until the user saves or dismisses it.
- **Dirty** = any file added or removed, or any config change, since the last save or restore (theme excluded). `beforeunload` prompts while dirty.

### 7.3 Sites
- **Counter names table**: name in counter file (with New badge), serial(s), first/last record, hours, files, and a "Site" select that reassigns the name to an existing site or to "New site…". Reassigning splits or combines; there is no free-text rename here.
- **Sites table**: site name, which is **editable here and only here** (a rename rewrites aliases, the sites entry and exclusions); names merged; "Divide counts by 2" toggle (helper: "Use when the counter sees each visitor twice, e.g. on an out-and-back trail"); "Include in All-sites totals" toggle (helper: "To approximate area visits, include only counters at separate entry points"); and the overlap policy, shown only when distinct serials overlap.
- **Combine B into A**: A's settings win. If `halve` or `includeInAll` differ, a confirmation lists the differences. B's site-scoped exclusions become `counter`-scoped exclusions for B's raw names, so they don't delete A's good data, and the user is told.
- **Separate** (per merged raw name): the name becomes its own site with default settings. Exclusions stay as they are, with a notice.
- **Remove** (per site, in the Sites table): sets `removed` (§5 step 4a). It applies at once with no dialog, because it's undone just as easily: the result line offers **Undo**, and the site moves to a **Removed sites** list below the table (name, counters, amount and span of data, **Restore**). Restoring brings back the site with the settings, aliases and exclusions it had. A removed site has no row in the Sites table, no report tab and no merge suggestions. Its counters stay in the counter names table, where the select shows "<site> (removed)". Moving a counter to another site takes it out of the removed site. A site can't be renamed to, or created with, the name of a removed site; the user is told to restore it first. The All-sites notes and the About sheet list the removed sites. When every site is removed, the report says so and points to Sites.
- Sites with no data don't appear as rows or report tabs. Their config entries are kept.
- Merge suggestions with evidence (§6.4), offering Combine / Not the same.

### 7.4 Exclusions
- A per-site timeline (A9) with zoom. **Brush a range to add an exclusion**. Touch fallback: tap a start day and an end day.
- The form defaults to **whole days**: start date and inclusive end date, stored as `[startT00:00, (end+1)T00:00)`. An "Include hours" toggle shows whole-hour selects. Sites with non-hourly data allow whole days only.
- Target: "Every site" | a site | a single counter (within a combined site).
- A summary before saving and in the list: "1–3 Feb 2025 · 3 days · 72 hours · 1,234 users removed".
- **Suggested exclusions** (§6.4) are listed, with Exclude / Ignore / Show on timeline, and marked on the timeline.
- **Ignored suggestions** (§6.4) follow in a section that is collapsed by default (heading with a count, Show / Hide), each with Exclude / Restore / Show on timeline. They aren't marked on the timeline, except the one being shown, and don't count as suggestions to review in the card summary. Ignore and Restore move a suggestion between the two lists at once, before the engine recomputes.
- Each high-day or spike-hour suggestion, ignored or not, shows a small column chart of users per hour (§6.4 hourly view), so the user can tell a real event from a counter fault before deciding. It sits to the right of the suggestion's text (below it on narrow screens) and is sized so the row is no taller than its text. One chart covers every day the suggestion touches, the days running on one after the other. The hours a spike suggestion would exclude are drawn in the suggestion colour, and the typical day nearby is a dashed grey line. It has a one-line legend, a two-line tooltip per hour placed beside the chart (left of it, or above it when stacked) so it never covers the plot, and a screen-reader summary (the busiest hour against the typical day). It has no table view, unlike the report charts (§7.1): it's a glance aid beside the text, and the timeline's table and the report hold the numbers. A day recorded only as daily or multi-hour totals gets a sentence instead of a chart.

### 7.5 Season
- Preset buttons (Calendar year / Winter Nov–May / Summer May–Oct / Custom), month/day selects for custom, and a week-numbering select ("Weeks from season start" / "ISO weeks (Mon–Sun)").
- A summary: "Season 2024–25 runs Nov 1, 2024 – May 31, 2025. 1,234 users outside the season are not analysed."
- If the preset is calendar and ≥ 80% of the **counts** fall in Nov–May while spanning Jan 1, suggest the winter preset (likewise for summer: ≥ 80% of counts in May–Oct and < 20% of data days in Nov–Apr). Ignoring it stores `season:<preset>` in `dismissedSuggestions`.

### 7.6 Report
- Scope tabs: All sites first, then each site. Season filter for A1/A2/A8 (All seasons combined, or one season).
- One-line coverage summary per scope; site × season coverage table for All sites; included-site list for All sites.
- **Missing days** (§6.5), closed until asked for: a site select (All sites: every site with a season to show; a site's tab: that site), a season select showing each season's coverage, a one-line summary, a month-by-day calendar (one row per month in season order, one cell per day, coloured by status, with a hover title) and a table of the ranges (days, count, what). Each figure in the All-sites coverage table is a button that opens the panel on that site and season and moves focus to its heading.
- Chart cards A1–A8, then A10 on the All-sites tab only. Each card has a title (preset wording), a one-line definition, the chart, a **Table** toggle (accessible table with the same numbers), and **PNG / SVG / CSV** buttons.
- **Specific empty states** instead of blank axes, e.g. "Hour-of-day needs hourly data; this site records daily totals", "Needs at least two seasons", "No complete days in this period", "All data for this site is excluded or outside the season".
- Report header buttons: **Spreadsheet (.xlsx)**, **All charts (.zip)** (dialog: this scope / all scopes), **Save project (.zip)**.
- While recomputing, charts stay visible with an "Updating…" overlay.

### 7.7 Terminology (UI copy)
"Name in counter file" (not raw name) · "Combine"/"Separate" (not merge) · "Divide counts by 2" · "Include in All-sites totals" · "Every site" (exclusion target `all`) · Year/Season wording by preset · "Timestamp files: support is new, check results" · "Synthetic example data".

---

## 8. Exports

### 8.1 Charts
- PNG/SVG/zip are always rendered from an **offscreen instance at 1600×900 CSS px** (PNG at pixelRatio 2), in the **light theme**, regardless of screen size or theme. PNG and SVG use the same option; SVG uses the SVG renderer.
- **Export-only header**: project name · scope · analysis title · season(s) and window.
- **Export-only footnote**: "All sites = A + B + C" (All scope), "Counts divided by 2: B", "N exclusion ranges applied", "Data 27 Dec 2024 – 1 Apr 2025 (45% of season)", "Generated YYYY-MM-DD with TrailCount". Over several seasons the coverage is pooled like one season's (§6.3): covered site-hours ÷ Σ (active sites × hours in each season).
- A legend is always shown for 2+ series, and the y-axis is named with units ("Average users per hour").
- Filenames: `<project>_<scope>_<analysis>_<season>.png` (slugified).
- **All charts zip**: A1/A2/A8 as "all seasons" plus the most recent season; the other charts once. A10 is in the All-sites folder only. Organised as `<scope>/<NN>-<analysis>[-<season>].png`, where NN is the chart's place in the report order (A10 is 09), so a chart has the same number in every folder. Charts are rendered one at a time with progress and Cancel. Empty charts are skipped and listed in an index `README.txt`. Filename: `<project>-charts-YYYY-MM-DD.zip`.

### 8.2 Spreadsheet (`<project>-report-YYYY-MM-DD.xlsx`)
- **About**: project name, generated-at, app version, season definition and wording, week numbering, the site table (names in counter files → site, divide by 2, include in All, overlap policy) followed by the removed sites, exclusions (with target and reason), methodology notes (the §5–6 definitions in plain language, including the counter-clock note and the "counter passes" note), and the disclaimer.
- Report-ready **wide** sheets, mirroring the on-screen tables:
  - `Season totals`: rows = scopes, columns per season (total, coverage %), plus Δ% (like-for-like).
  - `Share by site` (A10): the sites in the All-sites totals, for all seasons combined and each season. A Total users block (users, share, coverage, then the All-sites row) and an Average users per complete day block (average, share, complete days, then the sum of the averages), followed by notes on coverage and on sites left out of the All-sites totals.
  - `Monthly`, `Weekly`, `Day of week`, `Hour of day`: one block per scope (a scope title row, then rows in season order and one column per season, with "all seasons" where relevant), with a blank row between blocks.
- Tidy **long** sheets with a `Scope` column, frozen bold header and auto-filter:
  - `Data – Season totals`, `Data – Season change`, `Data – Monthly`, `Data – Weekly` (with start/end dates), `Data – Daily` (hours covered, complete flag), `Data – Day of week` (mean, median, n), `Data – Hour of day`, `Data – Hour x weekday`.
  - `Coverage`: per site first/last record, hours, complete days, and site × season coverage %.
  - `Missing days` (§6.5): per site and season, one row per range (site, season, from, to, days, no data / excluded by you / partial day, hours recorded, hours excluded, before-first / after-last note), one "After your latest data" row for a season in progress, and one "None" row for a season with every day complete.
  - `Quality`: grouped issues.
- Optional **`Hourly data`** (site, datetime, users after halving/exclusions): a checkbox in the download dialog, on by default below 300k rows, off above that, and impossible above 1,000,000 rows. When it's omitted, a separate "Hourly data (.csv)" download is offered, and the About sheet notes it.
- Numbers are unrounded, with display formats `#,##0` (totals), `#,##0.0` (averages) and `0.0%` (coverage/Δ%). Dates are real Excel date cells.

### 8.3 CSV
Per chart: the wide table from that card's table view. UTF-8 with BOM and CRLF line endings. Text starting with `= + - @` (also full-width forms, after leading spaces, or starting with a tab or CR) is escaped against formula injection with a leading `'`. The only exemption is text that is a plain number (`-5`, `12.5%`); anything else starting with `-`, such as `-1+…`, is escaped.

### 8.4 Project zip (`<project>-project-YYYY-MM-DD.zip`)
- Contents: `config.json`; `data/<originalName>`, stored byte-for-byte, with name collisions getting a ` (2)` suffix; and `README.txt`. The README covers how to restore ("drop this zip onto the app; if your browser unzipped it, drop the whole folder"), the file list, and the disclaimer.
- `knownCounterNames` is updated at save time.

---

## 9. Architecture, stack, tests

- **Stack**: Vite + React + TypeScript (strict); plain CSS with design tokens; Apache ECharts (tree-shaken `echarts/core`, canvas on screen, SVG renderer for SVG export); `fflate` for zip; a custom minimal XLSX writer on `fflate`, with no other runtime dependencies. MIT licence.
- **Engine in a Web Worker**: parsing, the pipeline, analysis, suggestions, and building the XLSX and project zip all run in a module worker behind a small async API. The main thread does UI, ECharts and downloads. All engine functions are pure and synchronous, and are unit-tested directly.
- **Incremental**: per-site series are memoised on (the site's raw names, the relevant files, its aliases/exclusions/settings, season). Changing notes or an exclusion reason doesn't trigger a recompute. Analysis is computed for every scope; this is cheap relative to rendering. Charts mount lazily (IntersectionObserver).
- **Performance budget** (acceptance test on synthetic data): 1M hourly bins processed and analysed in under 5 s in Node, and an exclusion change re-analysed in under 1 s.
- **Tests**:
  - Vitest unit tests for the parser (synthetic fixtures covering every §2 rule, plus a skip-if-missing test on the real local file), the pipeline, analyses (expected values computed by hand or by an independent reference script, **never from any manufacturer software**), config validation and migration, zip round-trip, xlsx validity, and CSV.
  - Unit tests also run under two non-UTC TZs.
  - Playwright E2E: load the synthetic sample → combine → exclude → season → download xlsx/project zip → reload → restore zip → add a file → same numbers. It asserts no cross-origin or post-load network requests and uses a non-UTC `timezoneId`.

## 10. Out of scope (v1)
- Imputing missing data or estimating full-season totals.
- Weather; maps; multi-user sharing.
- Any device communication.
- Assigning a counter to different sites by date range (for a counter moved without being renamed or erased). It's documented as a known limitation.
- Reading other vendors' formats.
- Parsing reports or processed data exported from DataNet, as opposed to raw counter/dock text files. This is excluded to avoid derivative works of DataNet Content.
