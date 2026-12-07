# Trail Counter Analysis

A browser-based tool for analyzing the text data files downloaded from trail
counters (see [Independence and trademarks](#independence-and-trademarks) for
which files it reads). Load one or more files, clean up site names, choose a
season, and get charts and spreadsheets of visitor use. Nothing is uploaded
anywhere: every file is processed locally in your browser.

## What it does

- **Reads counter download files** (`.TXT`). A single file can contain many
  counters/sites. Re-downloads that overlap earlier files are de-duplicated
  automatically.
- **Configuration**
  - Rename sites, or merge sites whose counter names were misspelled.
  - Remove a site from the results (e.g. a test counter). Its files stay in the project unchanged, and you can restore it.
  - Divide counts in half per site (out-and-back trails where each visitor passes twice).
  - Exclude date/time ranges per site (or for all sites), e.g. when a counter malfunctioned.
  - Choose the analysis season: calendar year, winter (Nov–May, for ski areas), summer, or custom.
- **Reports**, for each site and for all sites together:
  users per hour of day, per day of week, per day of the season, per week, per
  month, total user-days per season, season-to-season change (raw and
  like-for-like), and an hour × weekday heatmap. On the All-sites tab, pie
  charts show each site's **share of users**, for all seasons combined and for
  each season (by total, or by average per complete day for sites with
  different amounts of data). A **Missing days** view shows,
  for each site and season, a calendar of the days with no data, partial days and
  days you excluded, and lists them as date ranges.
- **Downloads**: each chart as PNG/SVG/CSV, all charts as a zip, a full
  spreadsheet (`.xlsx`), and a **project zip**.

## Saving your work: the project zip

"Save project" downloads a zip holding every file you loaded (byte-for-byte)
plus a `config.json` with your site merges, halving choices, exclusions and
season. Next time, drop that zip into the app first, then add the new files from
your counters. Overlapping data is detected and counted only once.

## Development

```bash
npm install
npm run dev        # local dev server
npm test           # unit tests (Vitest)
npm run test:e2e   # end-to-end test (Playwright)
npm run build      # static build in dist/ — host anywhere (relative paths)
```

Documentation: [docs/SPEC.md](docs/SPEC.md) (design and analysis definitions).

## Independence and trademarks

Reads the text files exported from TRAFx trail counters.

This is an independent open-source project. It is **not affiliated with,
endorsed by, or supported by TRAFx Research Ltd.** "TRAFx" is a trademark of
its owner and is used here only to describe which files the tool can read.

The tool was written from its own requirements and from the structure of
users' own data files. It does not use, connect to, copy, or imitate any
manufacturer software or online service. It does not communicate with counters
or docks, and it never modifies devices or produces files to load onto them.
Counter data belongs to the people who collected it. This tool only reads the
files you choose, inside your own browser.

## License

MIT. See [LICENSE](LICENSE).
