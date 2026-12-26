// ManyHawk Strike settings Dave can change without touching the app code.
// Keys typed into the app's Settings screen override these on that phone.
window.MH_CONFIG = {
  // LINZ Data Service (data.linz.govt.nz): a free API key, and the layer id of
  // "Chart NZ 533 Firth of Thames" (the number in the layer's web address).
  ldsKey: '',
  chartLayerId: '51278', // Chart NZ 533 Firth of Thames on data.linz.govt.nz

  // LINZ Basemaps (basemaps.linz.govt.nz) API key for the aerial photo layer.
  // Left blank, the app tries without a key.
  basemapsKey: '',

  // The box saved for offline use: Turua out across the Firth of Thames.
  // Widen it here when Steve starts going further.
  bounds: [[-37.32, 175.15], [-36.80, 175.72]],
  minZoom: 9,
  maxZoom: 15, // deepest zoom saved offline; the map can still zoom in further

  // Turua boat ramp (approximate), used as the start view.
  home: [-37.243, 175.563],

  // LINZ tide prediction CSVs for the Thames standard port, saved in /tides.
  tideFiles: ['tides/Thames 2026.csv', 'tides/Thames 2027.csv'],

  // true: the CSV times are New Zealand clock time (NZDT in summer).
  // false: the CSV times are always NZST (UTC+12) and the app adds daylight saving.
  tideTimesIncludeDST: true,

  // Turua ramp offset from Thames, in minutes later. An estimate until checked on the water.
  turuaOffset: { highMin: 45, lowMin: 75 },

  // Point used for swell if the marine model has no data at the catch position.
  marineFallback: [-36.95, 175.38],
};
