# ManyHawk Strike

Steve's private fishing log for the Firth of Thames. An installed web app (PWA) for Android, like Lūdus Latīnus.

- Chart with live GPS position (LINZ chart NZ 533, saved on the phone for offline use)
- **Mark spot** and **Log catch** (species, count, length, weight, bait, released, undersize, photo, note)
- Every spot and catch records time, day, Thames tide (height, rising/falling, springs/neaps) and moon, all offline
- Weather (wind, gusts, pressure trend, swell, air and sea temperature) is added from Open-Meteo once the phone is back in coverage
- Spots stay on the phone. One-tap backup file to Google Drive or email, and restore

## Setup (Dave)

1. **Hosting**: GitHub Pages from `main`, root folder (Settings → Pages), same as Lūdus Latīnus.
2. **Chart**: get a free LINZ Data Service API key (data.linz.govt.nz → your account → API keys) and the layer id of
   "Chart NZ 533 Firth of Thames". Put both in `config.js` (or type them into the app under Settings → Chart keys).
3. **Tides**: add the LINZ Thames CSVs to `tides/` (see `tides/README.md`).
4. On Steve's phone, open the site in Chrome, tap ⋮ → **Add to Home screen**, then in the app:
   Settings → **Download chart for offline** (on Wi-Fi). Set Battery for the app to **Unrestricted**.

## Files

Plain static files, no build step: `index.html`, `style.css`, `app.js`, `config.js`, `sw.js` (offline), `manifest.json`,
`img/` (Grok artwork), `vendor/leaflet/` (map library), `tides/`.

Charts and tides © Toitū Te Whenua LINZ, CC BY 4.0, not for navigation. Weather: Open-Meteo.com, CC BY 4.0. Map: Leaflet (BSD-2).
