# Tehran_Seasonax

Seasonality analyzer for 19 Tehran-market assets (Toman, Jalali calendar) plus the TEPIX total index (index points).

- `public/index.html` - the whole app (single file, data embedded). Cloudflare serves the `public` folder.
  The asset list is the `CATALOG` block at the top of its script (add a line there to add an asset).
- `public/manifest.webmanifest`, `sw.js`, `*.png`, `favicon.ico` - "Add to Home Screen" / "Install app" support (icon = Tehran Seasonax image). The service worker caches nothing.
- `scripts/update-data.mjs` - nightly: reads each asset's full daily history from [hidevs/tabloo](https://github.com/hidevs/tabloo) and rewrites only the data block of `public/index.html`.
- `tepix-data/tepix.json` - the ONLY source of the Total Index (TEPIX, شاخص کل): you upload the full history yourself (TSETMC export format `{"indexB2":[...]}`); the updater converts it and embeds it in the page. See `tepix-data/README.md`.
- `.github/workflows/update-data.yml` - runs every day at 03:00 Tehran time, on demand, and automatically whenever `tepix-data/tepix.json` is pushed; it commits only if the data changed.

Data sources: TGJU via Tabloo; Total Index from the file you provide. Prices are informational only.
