# Tide tables

ManyHawk Strike reads LINZ tide predictions for the **Thames** standard port from this folder.

1. Go to the LINZ tide predictions page (linz.govt.nz → Sea → Tides → Tide predictions) and choose **Thames**.
2. Download the **CSV** for each year, e.g. `Thames 2026.csv` and `Thames 2027.csv`.
3. Put the files in this folder with exactly those names (they are listed in `config.js` under `tideFiles`).

Each new year, add the next year's file and its name to `config.js`.
You can also load a CSV straight on the phone: Settings → Tides → "Load a LINZ tide CSV".

Tide predictions © Toitū Te Whenua LINZ, CC BY 4.0.
