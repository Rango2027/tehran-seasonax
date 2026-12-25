# Tehran_Seasonax

Seasonality analyzer for the Tehran free-market US Dollar and 18K Gold (Toman, Jalali calendar).

- `public/index.html` - the whole app (single file, data embedded). This is what Cloudflare serves.
- `scripts/update-data.mjs` - reads the daily OHLC histories from [hidevs/tabloo](https://github.com/hidevs/tabloo) and rewrites only the data line of `public/index.html`.
- `.github/workflows/update-data.yml` - runs the script every day at 03:00 Tehran time (and on demand), commits if the data changed.
- `public/_headers` - makes browsers always re-check for the newest version.

Data source: TGJU via Tabloo. Prices are informational only.
