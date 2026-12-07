# TrailCount

A browser-based tool for analyzing the text data files downloaded from trail
counters (see [Independence and trademarks](#independence-and-trademarks) for
which files it reads). Load one or more files, clean up site names, choose a
season, and get charts and spreadsheets of visitor use. Nothing is uploaded
anywhere: every file is processed locally in your browser.

**Use it at <https://trailcount.net>.** The site is hosted on GitHub Pages,
which may log standard request data (IP address, browser) when the page loads.
Your files are never sent anywhere.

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

### Deployment

Merging a pull request into `main` deploys the site to <https://trailcount.net>.
The [Deploy to GitHub Pages](.github/workflows/deploy.yml) workflow lints,
runs the unit tests, builds, and publishes `dist/`. A run that fails a check
deploys nothing. You can also run it by hand from the Actions tab.

One-time setup, needed before the first deploy:

1. **Repository Settings → Pages**: set *Source* to **GitHub Actions** and
   *Custom domain* to `trailcount.net`. The custom domain is kept in this
   setting, not in a `CNAME` file.
2. **Verify the domain** before pointing DNS at GitHub, so no other repository
   can claim it: in your GitHub account's **Settings → Pages**, add
   `trailcount.net` and create the TXT record it shows
   (`_github-pages-challenge-<user>`) at the registrar.
3. **DNS for `trailcount.net`** at the registrar. First delete the registrar's
   default parking records (`@`, `www` and the `*` wildcard), then add:
   - `A` records for the apex: `185.199.108.153`, `185.199.109.153`,
     `185.199.110.153`, `185.199.111.153`
   - `AAAA` records for the apex: `2606:50c0:8000::153`, `2606:50c0:8001::153`,
     `2606:50c0:8002::153`, `2606:50c0:8003::153`
   - `CNAME` record `www` → `jessecrocker.github.io` (GitHub then redirects
     `www.trailcount.net` to `trailcount.net`)
4. **Enforce HTTPS** (repository Settings → Pages) as soon as GitHub has
   issued the certificate, which can take up to an hour after DNS resolves.
   This is required: the app hashes files with Web Crypto, which browsers only
   allow over HTTPS, so on `http://` it cannot load any file.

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
