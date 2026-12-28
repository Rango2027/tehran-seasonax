# Tehran_Seasonax

Seasonality analyzer for 19 Tehran-market assets (Toman, Jalali calendar) plus the TEPIX total index (index points).

- `public/index.html` - the whole app (single file, data embedded). Cloudflare serves the `public` folder.
  The asset list is the `CATALOG` block at the top of its script (add a line there to add an asset).
- `public/manifest.webmanifest`, `sw.js`, `*.png`, `favicon.ico` - "Add to Home Screen" / "Install app" support (icon = Tehran Seasonax image). The service worker caches nothing.
- `scripts/update-data.mjs` - nightly: reads each asset's full daily history from [hidevs/tabloo](https://github.com/hidevs/tabloo) and rewrites only the data block of `public/index.html`.
- `scripts/fetch_tepix.py` - nightly: downloads the TEPIX (شاخص کل) history with [pytse-client](https://github.com/Glyphack/pytse-client) from TSETMC into `data/tepix.json` (not committed); the updater merges it.
- `.github/workflows/update-data.yml` - runs both every day at 03:00 Tehran time (and on demand) and commits if the data changed.

Data sources: TGJU via Tabloo; TSETMC via pytse-client. Prices are informational only.
