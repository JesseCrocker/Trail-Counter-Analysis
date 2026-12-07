# Original requirements

Recorded 2026-12-06. This is the only source of the project's features (see
SPEC.md §1.1 Provenance). Features are justified by user need, never by
reference to any manufacturer software or service.

> I would like to build a web application to analyze data from trafx trail
> counters. It will be a single page application, that allows a user to upload
> one or more files from a trail counter, do some configuration, and generate
> reports. Graphs will be displayed, and there will be an option to download
> graphs, and download spreadsheets. There should also be an option to download
> a zip file containing all the uploaded files, plus a json config file. The
> next time they use the app, there should be an option to upload the zip file,
> and then upload new files from the counter. A single file can contain multiple
> sites.
>
> Things to analyze:
> - users per-hour
> - users per day of week
> - users per day of year
> - users per week of year
> - users per month
> - total user days per year
> - year to year change
> - analyze each per site, and all sites together
>
> Config options needed:
> - Whether to divide count in half, per site.
> - Combining multiple sites together, this usually happens due to misspelling
> - date/time ranges to exclude, per site
> - season range, for ski areas the relevant analysis period is november-may,
>   not january-december
>
> Make sure to not violate any parts of the [counter manufacturer's] terms of use.
