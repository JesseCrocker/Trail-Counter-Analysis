# Contributing

Thanks for helping. A few rules keep this project independent and respectful of
the counter manufacturer's published terms (see docs/SPEC.md §1.1):

1. **Features come from user needs.** Justify every feature by what users need
   to do with their own data, never by "another product does X". The original
   requirements are in docs/REQUIREMENTS.md.
2. **No manufacturer software or services as references.** Don't use the
   manufacturer's online service, its reports, screenshots, help pages or
   exports as a design reference, a test oracle, or a point of comparison. If you
   hold a licence for that service, don't access it for anything related to this
   project. Expected values in tests are computed by hand or by an independent
   script from raw counter files.
3. **No copying, no links.** Don't commit or attach any text, images, PDFs,
   manuals or web pages from the manufacturer's website, and don't link to it. A
   bare domain counts, because it auto-links. Summarise in your own words if you
   must.
4. **Descriptive use of the TRAFx name only.** It may appear only in the
   disclaimer and in one sentence saying which files the tool reads. Not in
   names, titles, file names, identifiers or logos.
5. **Never commit real counter data.** `sample-data/` is git-ignored. Use the
   synthetic generators in `src/lib/sample.ts` and `tests/fixtures/` for tests,
   with invented names, serials and counts, and no real banner lines.
6. **No network calls.** The app must make no requests after it loads: no CDNs,
   analytics, remote fonts or error reporting. The E2E test enforces this.

## Development

```bash
npm install
npm run dev
npm test            # unit tests
npm run test:tz     # unit tests under two non-UTC timezones
npm run test:e2e    # Playwright
npm run typecheck && npm run lint
```

Merging into `main` deploys the site to https://trailcount.net (see the
Deployment section of the README). Run the checks above before you merge.
