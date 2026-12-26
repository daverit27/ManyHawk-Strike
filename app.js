/* ManyHawk Strike: Steve's private fishing log.
   Everything is stored on the phone (IndexedDB). Nothing is uploaded anywhere.
   Phase 1: chart with live GPS, mark spot, log catch, tide/moon/sun captured offline,
   weather filled in once back in coverage, backup and restore. */
'use strict';

const CFG = window.MH_CONFIG;
const TZ = 'Pacific/Auckland';

/* ---------- Species and bait lists (generic for now; personalise later) ---------- */
const SPECIES = [
  { id: 'snapper', name: 'Snapper', img: 'img/species/snapper.jpg' },
  { id: 'kahawai', name: 'Kahawai', img: 'img/species/kahawai.jpg' },
  { id: 'trevally', name: 'Trevally', img: 'img/species/trevally.jpg' },
  { id: 'john-dory', name: 'John dory', img: 'img/species/john-dory.jpg' },
  { id: 'kingfish', name: 'Kingfish', img: 'img/species/kingfish.jpg' },
  { id: 'tarakihi', name: 'Tarakihi', img: 'img/species/tarakihi.jpg' },
  { id: 'gurnard', name: 'Gurnard', img: null },
  { id: 'other', name: 'Other', img: null },
];
const BAITS = ['Pilchard', 'Squid', 'Bonito', 'Mullet', 'Soft bait', 'Other'];
const speciesById = id => SPECIES.find(s => s.id === id) || SPECIES[SPECIES.length - 1];
const speciesName = c => c.species === 'other' ? (c.speciesOther || 'Other') : speciesById(c.species).name;
const baitName = c => c.bait === 'Other' ? (c.baitOther || 'Other') : (c.bait || '');

/* ---------- Small helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtTime = t => new Intl.DateTimeFormat('en-NZ', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(t);
const fmtDate = t => new Intl.DateTimeFormat('en-NZ', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(t);
const fmtDateTime = t => fmtDate(t) + ', ' + fmtTime(t);
const fmtDow = t => new Intl.DateTimeFormat('en-NZ', { timeZone: TZ, weekday: 'long' }).format(t);
const fmtMins = m => { m = Math.round(Math.abs(m)); const h = Math.floor(m / 60); return h ? `${h}h${String(m % 60).padStart(2, '0')}` : `${m}m`; };
const compass = d => d == null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((d % 360) + 360) % 360 / 45) % 8];
const num = v => (v === '' || v == null || isNaN(+v)) ? null : +v;

function toast(msg, ms = 2400) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}
function confirmBox(msg, yes = 'OK') {
  return new Promise(res => {
    const m = $('#modal'); $('p', m).textContent = msg; $('[data-a=yes]', m).textContent = yes; m.hidden = false;
    m.onclick = e => { const a = e.target.dataset.a; if (!a) return; m.hidden = true; res(a === 'yes'); };
  });
}
function distM(a, b) { // metres between {lat,lon}
  const R = 6371000, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/* ---------- Storage (IndexedDB) ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('manyhawk', 1);
      r.onupgradeneeded = () => { for (const s of ['spots', 'catches', 'photos', 'meta']) r.result.createObjectStore(s, { keyPath: 'id' }); };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode); const s = t.objectStore(store); const r = fn(s);
      t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  get(store, id) { return this.tx(store, 'readonly', s => s.get(id)); },
  put(store, obj) { return this.tx(store, 'readwrite', s => s.put(obj)); },
  del(store, id) { return this.tx(store, 'readwrite', s => s.delete(id)); },
  async meta(id, value) {
    if (value === undefined) { const r = await this.get('meta', id); return r ? r.value : undefined; }
    return this.put('meta', { id, value });
  },
};
async function touched() { await DB.meta('lastChange', Date.now()); updateBanner(); }

/* ---------- Settings (per phone, override config.js) ---------- */
const Settings = {
  async load() {
    const s = (await DB.meta('settings')) || {};
    this.v = Object.assign({
      ldsKey: CFG.ldsKey, chartLayerId: CFG.chartLayerId, basemapsKey: CFG.basemapsKey,
      turuaHigh: CFG.turuaOffset.highMin, turuaLow: CFG.turuaOffset.lowMin,
      keepAwake: false, light: false, layer: 'chart',
    }, s);
  },
  async save() { await DB.meta('settings', this.v); },
};

/* ---------- Tides: LINZ Thames predictions ---------- */
const Tides = {
  events: [], // [{t, h, type:'H'|'L'}] sorted, Thames times
  // Convert NZ wall clock to a timestamp.
  wall(y, mo, d, hh, mm) {
    const guess = Date.UTC(y, mo - 1, d, hh, mm) - 12 * 3600e3;
    if (!CFG.tideTimesIncludeDST) return guess; // fixed NZST
    for (const off of [12, 13]) {
      const t = Date.UTC(y, mo - 1, d, hh, mm) - off * 3600e3;
      const p = new Intl.DateTimeFormat('en-NZ', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
        .formatToParts(t).reduce((o, x) => (o[x.type] = +x.value, o), {});
      if (p.hour === hh && p.minute === mm && p.day === d) return t;
    }
    return guess;
  },
  parseCSV(text) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
      const c = line.split(',').map(x => x.trim().replace(/^"|"$/g, ''));
      if (c.length < 6) continue;
      const d = +c[0], mo = +c[2], y = +c[3];
      if (!(d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y > 1999)) continue;
      for (let i = 4; i + 1 < c.length; i += 2) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(c[i]); const h = parseFloat(c[i + 1]);
        if (!m || isNaN(h)) continue;
        out.push({ t: this.wall(y, mo, d, +m[1], +m[2]), h });
      }
    }
    return out;
  },
  setEvents(list) {
    const map = new Map();
    for (const e of [...this.events, ...list]) map.set(e.t, e);
    const ev = [...map.values()].sort((a, b) => a.t - b.t);
    ev.forEach((e, i) => {
      const nb = [ev[i - 1], ev[i + 1]].filter(Boolean);
      const avg = nb.reduce((s, x) => s + x.h, 0) / (nb.length || 1);
      e.type = e.h >= avg ? 'H' : 'L';
    });
    this.events = ev;
    const ranges = [];
    for (let i = 1; i < ev.length; i++) ranges.push(Math.abs(ev[i].h - ev[i - 1].h));
    ranges.sort((a, b) => a - b);
    this.p25 = ranges[Math.floor(ranges.length * .25)] || 0;
    this.p75 = ranges[Math.floor(ranges.length * .75)] || 99;
  },
  async load() {
    const saved = await DB.meta('tideEvents');
    if (saved && saved.length) this.setEvents(saved);
    let added = 0;
    for (const f of CFG.tideFiles) {
      try {
        const r = await fetch(encodeURI(f));
        if (!r.ok) continue;
        const ev = this.parseCSV(await r.text());
        if (ev.length) { this.setEvents(ev); added += ev.length; }
      } catch (e) { /* offline or missing: keep what is saved */ }
    }
    if (added) await DB.meta('tideEvents', this.events.map(({ t, h }) => ({ t, h })));
  },
  async importText(text) {
    const ev = this.parseCSV(text);
    if (!ev.length) throw new Error('No tide rows found in that file');
    this.setEvents(ev);
    await DB.meta('tideEvents', this.events.map(({ t, h }) => ({ t, h })));
    return ev.length;
  },
  range() { return this.events.length ? [this.events[0].t, this.events[this.events.length - 1].t] : null; },
  at(t) {
    const ev = this.events;
    if (ev.length < 2 || t < ev[0].t || t > ev[ev.length - 1].t) return null;
    let lo = 0, hi = ev.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ev[m].t <= t) lo = m; else hi = m; }
    const a = ev[lo], b = ev[hi];
    const f = (t - a.t) / (b.t - a.t);
    const h = a.h + (b.h - a.h) * (1 - Math.cos(Math.PI * f)) / 2;
    const range = Math.abs(b.h - a.h);
    return {
      height: Math.round(h * 100) / 100,
      stage: b.type === 'H' ? 'Rising' : 'Falling',
      prev: { type: a.type, t: a.t, h: a.h }, next: { type: b.type, t: b.t, h: b.h },
      minsSince: Math.round((t - a.t) / 60000), minsTo: Math.round((b.t - t) / 60000),
      range: Math.round(range * 100) / 100,
      rangeClass: range >= this.p75 ? 'Springs' : range <= this.p25 ? 'Neaps' : 'Mid',
    };
  },
  describe(td) {
    if (!td) return 'No tide table for this date';
    const last = td.prev.type === 'H' ? 'high' : 'low';
    return `${td.stage}, ${fmtMins(td.minsSince)} after ${last} · ${td.rangeClass}`;
  },
  turua(e) { return e.t + 60000 * (e.type === 'H' ? Settings.v.turuaHigh : Settings.v.turuaLow); },
};

/* ---------- Moon and sun (calculated on the phone) ---------- */
const Astro = {
  moon(t) {
    const days = t / 864e5 + 2440587.5 - 2451550.1;
    const age = ((days / 29.530588853) % 1 + 1) % 1;
    const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
    return { name: names[Math.round(age * 8) % 8], age: Math.round(age * 29.53 * 10) / 10, illum: Math.round((1 - Math.cos(2 * Math.PI * age)) / 2 * 100) };
  },
  sun(t, lat, lon) { // sunrise/sunset (SunCalc method)
    const rad = Math.PI / 180, J1970 = 2440588, J2000 = 2451545, dayMs = 864e5;
    const d = t / dayMs - 0.5 + J1970 - J2000, lw = -lon * rad, phi = lat * rad;
    const n = Math.round(d - 0.0009 - lw / (2 * Math.PI));
    const ds = 0.0009 + lw / (2 * Math.PI) + n;
    const M = rad * (357.5291 + 0.98560028 * ds);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(rad * 23.4397) * Math.sin(L));
    const Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const w = Math.acos((Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));
    const Jset = J2000 + 0.0009 + (w + lw) / (2 * Math.PI) + n + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const Jrise = Jnoon - (Jset - Jnoon);
    const toMs = j => Math.round((j + 0.5 - J1970) * dayMs);
    return { rise: toMs(Jrise), set: toMs(Jset) };
  },
};

/* ---------- Conditions snapshot ---------- */
function snapshot(t, lat, lon) {
  return {
    time: t, dow: fmtDow(t),
    tide: Tides.at(t),
    moon: Astro.moon(t),
    sun: Astro.sun(t, lat, lon),
    weather: { status: 'pending' },
  };
}

/* ---------- Weather (Open-Meteo, filled in when back in coverage) ---------- */
const Weather = {
  busy: false,
  ymd(t) { return new Date(t).toISOString().slice(0, 10); },
  async getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); },
  hourIndex(times, t) { const key = new Date(Math.round(t / 3600e3) * 3600e3).toISOString().slice(0, 13); return times.findIndex(x => x.startsWith(key)); },
  async fetchFor(t, lat, lon) {
    const start = this.ymd(t - 864e5), end = this.ymd(t + 3600e3);
    const old = Date.now() - t > 80 * 864e5;
    const base = old ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
    const q = `latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&start_date=${start}&end_date=${end}&timezone=GMT`;
    const w = await this.getJSON(`${base}?${q}&wind_speed_unit=kn&hourly=temperature_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,cloud_cover,precipitation`);
    const i = this.hourIndex(w.hourly.time, t);
    if (i < 0 || w.hourly.wind_speed_10m[i] == null) throw new Error('No weather for that hour yet');
    const H = w.hourly, p3 = i >= 3 ? H.pressure_msl[i - 3] : null;
    const out = {
      status: 'filled', source: 'Open-Meteo', fetched: Date.now(),
      windKn: H.wind_speed_10m[i], windDir: H.wind_direction_10m[i], gustKn: H.wind_gusts_10m[i],
      pressure: H.pressure_msl[i], pressureTrend3h: p3 == null ? null : Math.round((H.pressure_msl[i] - p3) * 10) / 10,
      airC: H.temperature_2m[i], cloud: H.cloud_cover[i], rainMm: H.precipitation[i],
    };
    for (const [la, lo] of [[lat, lon], CFG.marineFallback]) {
      try {
        const m = await this.getJSON(`https://marine-api.open-meteo.com/v1/marine?latitude=${la.toFixed(4)}&longitude=${lo.toFixed(4)}&start_date=${start}&end_date=${end}&timezone=GMT&hourly=wave_height,swell_wave_height,swell_wave_period,swell_wave_direction,sea_surface_temperature`);
        const j = this.hourIndex(m.hourly.time, t);
        if (j < 0 || m.hourly.wave_height[j] == null) continue;
        Object.assign(out, {
          waveM: m.hourly.wave_height[j], swellM: m.hourly.swell_wave_height[j], swellS: m.hourly.swell_wave_period[j],
          swellDir: m.hourly.swell_wave_direction[j], seaC: m.hourly.sea_surface_temperature[j],
          marinePoint: la === lat ? 'catch' : 'firth',
        });
        break;
      } catch (e) { /* try the fallback point */ }
    }
    return out;
  },
  async fillPending(manual) {
    if (this.busy || !navigator.onLine) { if (manual) toast(navigator.onLine ? 'Already checking' : 'No signal, will try later'); return; }
    this.busy = true;
    let filled = 0, failed = 0;
    try {
      for (const store of ['spots', 'catches']) {
        for (const rec of await DB.all(store)) {
          let changed = false;
          if (rec.cond && !rec.cond.tide) { const td = Tides.at(rec.cond.time); if (td) { rec.cond.tide = td; changed = true; } }
          if (rec.cond && rec.cond.weather.status !== 'filled' && Date.now() - rec.cond.time > 15 * 60000) {
            try { rec.cond.weather = await this.fetchFor(rec.cond.time, rec.lat, rec.lon); filled++; changed = true; }
            catch (e) { failed++; }
          }
          if (changed) await DB.put(store, rec);
        }
      }
    } finally { this.busy = false; }
    if (manual || filled) toast(filled ? `Weather added to ${filled} record${filled > 1 ? 's' : ''}` : failed ? 'Weather not available yet' : 'Nothing waiting for weather');
  },
};

/* ---------- Photos ---------- */
async function shrinkPhoto(file) {
  const img = await createImageBitmap(file);
  const s = Math.min(1, 1280 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.8));
}
const photoUrls = new Map();
async function photoURL(id) {
  if (!id) return null;
  if (photoUrls.has(id)) return photoUrls.get(id);
  const p = await DB.get('photos', id); if (!p) return null;
  const u = URL.createObjectURL(p.blob); photoUrls.set(id, u); return u;
}

/* ---------- Map ---------- */
let map, boatMarker, accCircle, follow = true, pos = null, spotLayer;
let localChart = null; // chart/chart.json, built from LINZ NZ 533 by tools/fetch_linz.py
async function loadLocalChart() {
  try { const r = await fetch('chart/chart.json'); if (r.ok) localChart = await r.json(); } catch (e) { /* offline, first run */ }
  if (localChart) await DB.meta('localChart', localChart); else localChart = (await DB.meta('localChart')) || null;
}
const tileUrls = {
  chart() { if (localChart) return 'chart/{z}/{x}/{y}.png';
    const v = Settings.v; return v.ldsKey && v.chartLayerId ? `https://tiles-a.data-cdn.linz.govt.nz/services;key=${v.ldsKey}/tiles/v4/layer=${v.chartLayerId}/EPSG:3857/{z}/{x}/{y}.png` : null; },
  aerial() { const k = Settings.v.basemapsKey; return `https://basemaps.linz.govt.nz/v1/tiles/aerial/WebMercatorQuad/{z}/{x}/{y}.webp${k ? '?api=' + k : ''}`; },
};
let baseLayer, chartLayer;
function setBaseLayer() {
  // Aerial photo underneath; the nautical chart on top (its edges are see-through).
  if (!baseLayer) baseLayer = L.tileLayer(tileUrls.aerial(), { maxNativeZoom: CFG.maxZoom, maxZoom: 18, minZoom: 7,
    attribution: 'Aerial © LINZ CC BY 4.0' }).addTo(map);
  else baseLayer.setUrl(tileUrls.aerial());
  if (chartLayer) { map.removeLayer(chartLayer); chartLayer = null; }
  const url = tileUrls.chart();
  if (Settings.v.layer === 'chart' && url) {
    const maxNative = localChart ? +String(localChart.zooms).split('-').pop() : CFG.maxZoom;
    chartLayer = L.tileLayer(url, { maxNativeZoom: maxNative, maxZoom: 18, minZoom: 7,
      bounds: localChart ? localChart.bounds : undefined,
      attribution: 'Chart NZ 533 © Toitū Te Whenua LINZ, CC BY 4.0 · Not for navigation' }).addTo(map);
  }
}
function initMap() {
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView(CFG.home, 12);
  setBaseLayer();
  spotLayer = L.layerGroup().addTo(map);
  map.on('dragstart', () => { follow = false; $('#btnCentre').classList.remove('on'); });
  $('#btnCentre').classList.add('on');
  $('#btnCentre').onclick = () => { follow = true; $('#btnCentre').classList.add('on'); if (pos) map.setView([pos.lat, pos.lon], Math.max(map.getZoom(), 14)); else toast('Waiting for GPS'); };
}
const boatSvg = '<svg viewBox="0 0 34 34"><path d="M17 2 L28 30 L17 24 L6 30 Z" fill="#F2A541" stroke="#041124" stroke-width="2.5" stroke-linejoin="round"/></svg>';
function startGPS() {
  if (!('geolocation' in navigator)) { $('#gpsState').textContent = 'GPS: not available'; return; }
  navigator.geolocation.watchPosition(p => {
    const c = p.coords, prev = pos;
    pos = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, heading: c.heading, speed: c.speed, t: p.timestamp };
    const ll = [pos.lat, pos.lon];
    if (!boatMarker) {
      boatMarker = L.marker(ll, { icon: L.divIcon({ className: 'boat', html: boatSvg, iconSize: [34, 34] }), zIndexOffset: 1000, interactive: false }).addTo(map);
      accCircle = L.circle(ll, { radius: pos.acc, color: '#F2A541', weight: 1, fillOpacity: .08, interactive: false }).addTo(map);
      map.setView(ll, 14);
    } else { boatMarker.setLatLng(ll); accCircle.setLatLng(ll).setRadius(pos.acc); }
    const svg = boatMarker.getElement() && boatMarker.getElement().querySelector('svg');
    if (svg && pos.heading != null && !isNaN(pos.heading) && pos.speed > 0.5) svg.style.transform = `rotate(${pos.heading}deg)`;
    if ((pos.speed == null || isNaN(pos.speed)) && prev && pos.t - prev.t > 0 && pos.t - prev.t < 30000)
      pos.speed = distM(prev, pos) / ((pos.t - prev.t) / 1000); // phone gave no speed: work it out
    const kmh = pos.speed != null && !isNaN(pos.speed) ? pos.speed * 3.6 : null;
    $('#spd').textContent = kmh == null ? '–' : kmh < 1 ? '0' : kmh < 10 ? kmh.toFixed(1) : Math.round(kmh);
    $('#gpsState').textContent = `GPS accuracy ±${Math.round(pos.acc)} m`;
    if (follow) map.panTo(ll, { animate: true });
  }, err => {
    $('#gpsState').textContent = err.code === 1 ? 'GPS: permission needed' : 'GPS: searching…';
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
}
async function drawSpots() {
  spotLayer.clearLayers();
  for (const s of await DB.all('spots')) {
    const m = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: `<div class="spot-pin"><span>${esc(s.icon || '🎣')}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 36] }) });
    m.bindTooltip(esc(s.name), { permanent: map.getZoom() >= 14, direction: 'right', className: 'spot-label', offset: [12, -18] });
    m.on('click', () => openSheet('spot', s.id));
    spotLayer.addLayer(m);
  }
}

/* ---------- Tide bar ---------- */
function updateTideBar() {
  const td = Tides.at(Date.now());
  if (!td) { $('#tideNow').textContent = Tides.events.length ? 'Tide: table out of date' : 'Tide: no table loaded'; return; }
  const nt = td.next.type === 'H' ? 'high' : 'low';
  $('#tideNow').textContent = `${td.stage === 'Rising' ? '▲' : '▼'} ${td.stage} · ${fmtMins(td.minsTo)} to ${nt} (${fmtTime(td.next.t)})`;
}

/* ---------- Backup reminder ---------- */
async function updateBanner() {
  const last = await DB.meta('lastBackup'), change = await DB.meta('lastChange');
  const b = $('#banner');
  if (change && (!last || change > last)) {
    b.hidden = false;
    b.title = last ? `Last backup ${fmtDate(last)}` : 'Not backed up yet';
    b.onclick = backupNow;
  } else b.hidden = true;
}

/* ---------- Mark spot ---------- */
function currentPos() {
  if (pos && Date.now() - pos.t < 120000) return pos;
  const c = map.getCenter(); toast('No GPS fix yet, used the middle of the map');
  return { lat: c.lat, lon: c.lng, acc: null };
}
async function newSpot(p, name) {
  const t = Date.now();
  const s = { id: uid(), name: name || `Spot ${fmtDate(t)} ${fmtTime(t)}`, lat: p.lat, lon: p.lon, acc: p.acc, icon: '🎣', notes: '', created: t, cond: snapshot(t, p.lat, p.lon) };
  await DB.put('spots', s); await touched(); await drawSpots();
  return s;
}
async function markSpot() {
  const s = await newSpot(currentPos());
  toast(`Spot saved · ${Tides.describe(s.cond.tide)}`);
  Weather.fillPending();
}

/* ---------- Sheets (Log, Settings, Catch form, Spot detail) ---------- */
const stack = [];
function setNav(v) { $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === v)); }
function closeSheets() { stack.length = 0; $('#sheet').hidden = true; setNav('chart'); drawSpots(); }
async function openSheet(view, arg, push = true) {
  if (push) { stack.push([view, arg]); history.pushState({ mh: stack.length }, ''); }
  const sh = $('#sheet'); sh.hidden = false;
  const body = $('.sheet-body', sh); body.innerHTML = ''; body.scrollTop = 0;
  if (view === 'log' || view === 'settings') setNav(view);
  await Views[view](body, arg, $('h2', sh));
}
function back() { history.back(); }
let pendingView = null;
window.addEventListener('popstate', e => {
  const depth = (e.state && e.state.mh) || 0;
  stack.length = Math.min(stack.length, depth);
  if (!stack.length) {
    closeSheets();
    if (pendingView) { const v = pendingView; pendingView = null; openSheet(v); }
  } else { const [v, a] = stack[stack.length - 1]; openSheet(v, a, false); }
});

function condHTML(cond, lat, lon) {
  if (!cond) return '';
  const td = cond.tide, w = cond.weather || {}, mo = cond.moon;
  const rows = [
    ['When', `${fmtDateTime(cond.time)}`],
    ['Tide (Thames)', td ? `${td.stage}, ${td.height} m` : 'No table yet'],
    ['Tide timing', td ? `${fmtMins(td.minsSince)} after ${td.prev.type === 'H' ? 'high' : 'low'}` : '–'],
    ['Springs/neaps', td ? `${td.rangeClass} (${td.range} m)` : '–'],
    ['Moon', mo ? `${mo.name}, ${mo.illum}%` : '–'],
    ['Sun', cond.sun ? `Up ${fmtTime(cond.sun.rise)}, down ${fmtTime(cond.sun.set)}` : '–'],
  ];
  if (w.status === 'filled') {
    rows.push(['Wind', `${compass(w.windDir)} ${Math.round(w.windKn)} kn, gusts ${Math.round(w.gustKn)}`]);
    rows.push(['Pressure', `${Math.round(w.pressure)} hPa${w.pressureTrend3h == null ? '' : w.pressureTrend3h > 0.5 ? ' rising' : w.pressureTrend3h < -0.5 ? ' falling' : ' steady'}`]);
    rows.push(['Swell', w.swellM != null ? `${w.swellM} m, ${w.swellS} s, from ${compass(w.swellDir)}` : 'n/a']);
    rows.push(['Air / sea', `${Math.round(w.airC)}°C${w.seaC != null ? ` / ${Math.round(w.seaC)}°C` : ''}`]);
  } else rows.push(['Weather', 'Added when back in coverage']);
  if (lat != null) rows.push(['Position', `${lat.toFixed(5)}, ${lon.toFixed(5)}`]);
  return `<div class="card cond">${rows.map(([k, v]) => `<div><b>${k}</b>${esc(v)}</div>`).join('')}</div>`;
}

const Views = {};

/* Log catch form (new or edit) */
Views.catch = async (body, id, h2) => {
  const lastBait = await DB.meta('lastBait');
  let c = id ? await DB.get('catches', id) : null;
  const isNew = !c;
  if (isNew) {
    const p = currentPos(); const t = Date.now();
    c = { id: uid(), time: t, lat: p.lat, lon: p.lon, acc: p.acc, species: 'snapper', count: 1, lengthCm: null, weightKg: null,
      bait: lastBait || 'Pilchard', released: false, undersize: false, note: '', photoId: null, cond: snapshot(t, p.lat, p.lon) };
  }
  h2.textContent = isNew ? 'Log catch' : 'Edit catch';
  let photoBlob = null;
  const pu = await photoURL(c.photoId);
  body.innerHTML = `
    <h3>Species</h3>
    <div class="species">${SPECIES.map(s => `<button class="sp ${s.id === c.species ? 'on' : ''}" data-sp="${s.id}">${s.img ? `<img src="${s.img}" alt="">` : `<span class="noimg">🐟</span>`}${esc(s.name)}</button>`).join('')}</div>
    <input type="text" id="spOther" placeholder="Which species?" value="${esc(c.speciesOther || '')}" ${c.species === 'other' ? '' : 'hidden'} style="margin-top:8px">
    <h3>How many and how big</h3>
    <div class="row">
      <div><label class="f">Count</label><div class="stepper"><button data-step="-1">−</button><input type="number" id="count" inputmode="numeric" value="${c.count}"><button data-step="1">+</button></div></div>
    </div>
    <div class="row">
      <div><label class="f">Length (cm)</label><input type="number" id="len" inputmode="decimal" value="${c.lengthCm ?? ''}" placeholder="e.g. 38"></div>
      <div><label class="f">Weight (kg)</label><input type="number" id="wt" inputmode="decimal" step="0.1" value="${c.weightKg ?? ''}" placeholder="optional"></div>
    </div>
    <h3>Bait</h3>
    <div class="chips">${BAITS.map(b => `<button class="chip ${b === c.bait ? 'on' : ''}" data-bait="${esc(b)}">${esc(b)}</button>`).join('')}</div>
    <input type="text" id="baitOther" placeholder="Which bait?" value="${esc(c.baitOther || '')}" ${c.bait === 'Other' ? '' : 'hidden'} style="margin-top:8px">
    <h3>Kept or released</h3>
    <label class="toggle">Released<input type="checkbox" id="released" ${c.released ? 'checked' : ''}></label>
    <label class="toggle">Under legal size<input type="checkbox" id="undersize" ${c.undersize ? 'checked' : ''}></label>
    <h3>Photo and note</h3>
    <label class="btn ghost" style="text-align:center">📷 ${c.photoId ? 'Change photo' : 'Add photo'}<input type="file" id="photo" accept="image/*" capture="environment" hidden></label>
    <img id="photoPrev" class="photo-prev" ${pu ? `src="${pu}"` : 'hidden'} alt="">
    <label class="f">Note</label><textarea id="note" placeholder="optional">${esc(c.note)}</textarea>
    <h3>Conditions (recorded automatically)</h3>
    ${condHTML(c.cond, c.lat, c.lon)}
    <button class="btn coral" id="save" style="margin-top:12px">Save catch</button>
    ${isNew ? '' : '<button class="btn ghost" id="del">Delete catch</button>'}`;
  $$('.sp', body).forEach(b => b.onclick = () => { c.species = b.dataset.sp; $$('.sp', body).forEach(x => x.classList.toggle('on', x === b)); $('#spOther', body).hidden = c.species !== 'other'; });
  $$('.chip', body).forEach(b => b.onclick = () => { c.bait = b.dataset.bait; $$('.chip', body).forEach(x => x.classList.toggle('on', x === b)); $('#baitOther', body).hidden = c.bait !== 'Other'; });
  $$('[data-step]', body).forEach(b => b.onclick = () => { const i = $('#count', body); i.value = Math.max(1, (+i.value || 1) + +b.dataset.step); });
  $('#photo', body).onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    photoBlob = await shrinkPhoto(f);
    const im = $('#photoPrev', body); im.src = URL.createObjectURL(photoBlob); im.hidden = false;
  };
  $('#save', body).onclick = async () => {
    c.count = Math.max(1, Math.round(num($('#count', body).value) || 1));
    c.lengthCm = num($('#len', body).value); c.weightKg = num($('#wt', body).value);
    c.speciesOther = c.species === 'other' ? $('#spOther', body).value.trim() : '';
    c.baitOther = c.bait === 'Other' ? $('#baitOther', body).value.trim() : '';
    c.released = $('#released', body).checked; c.undersize = $('#undersize', body).checked;
    c.note = $('#note', body).value.trim();
    if (photoBlob) { if (c.photoId) await DB.del('photos', c.photoId); c.photoId = uid(); await DB.put('photos', { id: c.photoId, blob: photoBlob }); }
    if (isNew) {
      const spots = await DB.all('spots');
      let near = null, best = 200;
      for (const s of spots) { const d = distM(s, c); if (d < best) { best = d; near = s; } }
      if (!near) near = await newSpot(c, `${speciesName(c)} spot ${fmtDate(c.time)}`);
      c.spotId = near.id;
    }
    await DB.put('catches', c); await DB.meta('lastBait', c.bait); await touched();
    toast(isNew ? `Saved: ${c.count} × ${speciesName(c)}` : 'Catch updated');
    Weather.fillPending();
    back();
  };
  if (!isNew) $('#del', body).onclick = async () => {
    if (!(await confirmBox('Delete this catch? This cannot be undone.', 'Delete'))) return;
    if (c.photoId) await DB.del('photos', c.photoId);
    await DB.del('catches', c.id); await touched(); toast('Catch deleted'); back();
  };
};

/* Spot detail */
Views.spot = async (body, id, h2) => {
  const s = await DB.get('spots', id);
  if (!s) { body.textContent = 'Spot not found'; return; }
  h2.textContent = s.name;
  const catches = (await DB.all('catches')).filter(c => c.spotId === s.id).sort((a, b) => b.time - a.time);
  const icons = ['🎣', '🐟', '🦈', '⭐', '⚓', '❌'];
  const here = pos ? distM(pos, s) : null;
  body.innerHTML = `
    ${here != null ? `<div class="card"><b>${here < 1000 ? Math.round(here) + ' m' : (here / 1852).toFixed(1) + ' nm'}</b> from the boat</div>` : ''}
    <label class="f">Name</label><input type="text" id="name" value="${esc(s.name)}">
    <label class="f">Icon</label>
    <div class="chips">${icons.map(i => `<button class="chip ${i === s.icon ? 'on' : ''}" data-icon="${i}">${i}</button>`).join('')}</div>
    <label class="f">Notes</label><textarea id="notes" placeholder="Depth, bottom, marks…">${esc(s.notes)}</textarea>
    <button class="btn gold" id="save" style="margin-top:12px">Save spot</button>
    <h3>Catches here (${catches.reduce((n, c) => n + c.count, 0)})</h3>
    <div id="clist"></div>
    <h3>When the spot was marked</h3>
    ${condHTML(s.cond, s.lat, s.lon)}
    <button class="btn ghost" id="show">Show on chart</button>
    <button class="btn ghost" id="del">Delete spot</button>`;
  await renderCatchList($('#clist', body), catches);
  $$('[data-icon]', body).forEach(b => b.onclick = () => { s.icon = b.dataset.icon; $$('[data-icon]', body).forEach(x => x.classList.toggle('on', x === b)); });
  $('#save', body).onclick = async () => { s.name = $('#name', body).value.trim() || s.name; s.notes = $('#notes', body).value.trim(); await DB.put('spots', s); await touched(); toast('Spot saved'); back(); };
  $('#show', body).onclick = () => { follow = false; $('#btnCentre').classList.remove('on'); history.go(-stack.length); map.setView([s.lat, s.lon], 15); };
  $('#del', body).onclick = async () => {
    const msg = catches.length ? `Delete this spot? Its ${catches.length} catch record(s) stay in the log.` : 'Delete this spot?';
    if (!(await confirmBox(msg, 'Delete'))) return;
    for (const c of catches) { c.spotId = null; await DB.put('catches', c); }
    await DB.del('spots', s.id); await touched(); toast('Spot deleted'); back();
  };
};

async function renderCatchList(el, catches) {
  if (!catches.length) { el.innerHTML = '<p class="muted">No catches yet.</p>'; return; }
  el.innerHTML = '';
  for (const c of catches) {
    const pu = await photoURL(c.photoId);
    const sp = speciesById(c.species);
    const thumb = pu || sp.img;
    const b = document.createElement('button'); b.className = 'item';
    const size = [c.lengthCm ? c.lengthCm + ' cm' : '', c.weightKg ? c.weightKg + ' kg' : ''].filter(Boolean).join(', ');
    const tags = [c.released ? 'released' : 'kept', c.undersize ? 'undersize' : ''].filter(Boolean).join(', ');
    b.innerHTML = `${thumb ? `<img src="${thumb}" alt="">` : '<span class="noimg">🐟</span>'}
      <div class="t"><div>${c.count} × ${esc(speciesName(c))}${size ? ' · ' + esc(size) : ''}</div>
      <div>${esc(fmtDateTime(c.time))} · ${esc(baitName(c))} · ${tags}</div>
      <div>${c.cond && c.cond.tide ? esc(c.cond.tide.stage + ', ' + c.cond.tide.rangeClass) : 'tide pending'}${c.cond && c.cond.weather.status === 'filled' ? ' · ' + compass(c.cond.weather.windDir) + ' ' + Math.round(c.cond.weather.windKn) + ' kn' : ' · weather pending'}</div></div>`;
    b.onclick = () => openSheet('catch', c.id);
    el.appendChild(b);
  }
}

/* Log list */
let logTab = 'catches', logFilter = '';
Views.log = async (body, _, h2) => {
  h2.textContent = 'Log';
  const catches = (await DB.all('catches')).sort((a, b) => b.time - a.time);
  const spots = (await DB.all('spots')).sort((a, b) => b.created - a.created);
  const total = catches.reduce((n, c) => n + c.count, 0);
  body.innerHTML = `
    <div class="tabs"><button data-tab="catches" class="${logTab === 'catches' ? 'on' : ''}">Catches (${total})</button><button data-tab="spots" class="${logTab === 'spots' ? 'on' : ''}">Spots (${spots.length})</button></div>
    ${logTab === 'catches' ? `<select id="filter"><option value="">All species</option>${SPECIES.map(s => `<option value="${s.id}" ${s.id === logFilter ? 'selected' : ''}>${s.name}</option>`).join('')}</select><div id="list" style="margin-top:10px"></div>` : '<div id="list"></div>'}`;
  $$('[data-tab]', body).forEach(b => b.onclick = () => { logTab = b.dataset.tab; Views.log(body, _, h2); });
  const list = $('#list', body);
  if (logTab === 'catches') {
    $('#filter', body).onchange = e => { logFilter = e.target.value; Views.log(body, _, h2); };
    await renderCatchList(list, catches.filter(c => !logFilter || c.species === logFilter));
  } else {
    if (!spots.length) list.innerHTML = '<p class="muted">No spots yet. Tap “Mark spot” on the chart.</p>';
    for (const s of spots) {
      const n = catches.filter(c => c.spotId === s.id).reduce((k, c) => k + c.count, 0);
      const b = document.createElement('button'); b.className = 'item';
      b.innerHTML = `<span class="noimg">${esc(s.icon || '🎣')}</span><div class="t"><div>${esc(s.name)}</div><div>${n} fish · marked ${esc(fmtDate(s.created))}</div></div>`;
      b.onclick = () => openSheet('spot', s.id);
      list.appendChild(b);
    }
  }
};

/* Settings, backup, chart download */
Views.settings = async (body, _, h2) => {
  h2.textContent = 'Settings';
  const v = Settings.v;
  const last = await DB.meta('lastBackup');
  const tiles = await DB.meta('tiles');
  const tr = Tides.range();
  const pending = [...await DB.all('spots'), ...await DB.all('catches')].filter(r => r.cond && r.cond.weather.status !== 'filled').length;
  const nextEv = Tides.events.filter(e => e.t > Date.now()).slice(0, 4);
  body.innerHTML = `
    <h3>Backup</h3>
    <div class="card">Last backup: <b>${last ? esc(fmtDateTime(last)) : 'never'}</b><br><span class="small muted">Saves spots, catches and photos to one file. Keep it in Google Drive or email it to yourself.</span></div>
    <button class="btn gold" id="backup">Back up now</button>
    <label class="btn ghost" style="text-align:center">Restore from a backup file<input type="file" id="restore" accept=".json,application/json" hidden></label>

    <h3>Tides</h3>
    <div class="card">${tr ? `Thames tides loaded: <b>${esc(fmtDate(tr[0]))}</b> to <b>${esc(fmtDate(tr[1]))}</b>` : '<b>No tide table loaded.</b> Add the LINZ Thames CSV.'}
      ${nextEv.length ? `<div class="small" style="margin-top:8px">${nextEv.map(e => `${e.type === 'H' ? 'High' : 'Low'} ${esc(fmtTime(e.t))} Thames, ~${esc(fmtTime(Tides.turua(e)))} Turua ramp (${e.h} m)`).join('<br>')}</div>` : ''}</div>
    <label class="btn ghost" style="text-align:center">Load a LINZ tide CSV<input type="file" id="tidefile" accept=".csv,text/csv" hidden></label>
    <div class="row"><div><label class="f">Turua: high is later by (min)</label><input type="number" id="tHigh" value="${v.turuaHigh}"></div>
      <div><label class="f">Turua: low is later by (min)</label><input type="number" id="tLow" value="${v.turuaLow}"></div></div>
    <p class="small muted">Turua offset is an estimate. Note when the water stops rising at the ramp and adjust.</p>

    <h3>Weather</h3>
    <div class="card">${pending} record${pending === 1 ? '' : 's'} waiting for weather.</div>
    <button class="btn sea" id="wx">Fetch weather now</button>

    <h3>Chart</h3>
    <div class="card small">Offline chart: ${tiles ? `<b>${tiles.count} tiles saved ${esc(fmtDate(tiles.at))}</b>` : '<b>not downloaded yet</b>'}<br>Download at home on Wi-Fi. Area: Firth of Thames from Turua.</div>
    <div class="tabs"><button data-layer="chart" class="${v.layer === 'chart' ? 'on' : ''}">Nautical chart</button><button data-layer="aerial" class="${v.layer === 'aerial' ? 'on' : ''}">Aerial photo</button></div>
    <button class="btn sea" id="dl">Download chart for offline</button>
    <div class="progress" id="prog" hidden><div></div></div><div class="small muted" id="progText"></div>
    <details style="margin-top:12px"><summary class="small muted">Chart keys (Dave)</summary>
      <label class="f">LINZ Data Service API key</label><input type="password" id="ldsKey" value="${esc(v.ldsKey)}">
      <label class="f">Chart NZ 533 layer id</label><input type="text" id="layerId" value="${esc(v.chartLayerId)}">
      <label class="f">LINZ Basemaps API key (aerial)</label><input type="password" id="bmKey" value="${esc(v.basemapsKey)}">
    </details>

    <h3>Screen</h3>
    <label class="toggle">Keep screen on while chart is open<input type="checkbox" id="awake" ${v.keepAwake ? 'checked' : ''}></label>
    <label class="toggle">Bright-sun (light) mode<input type="checkbox" id="light" ${v.light ? 'checked' : ''}></label>
    <p class="small muted">On the Samsung, set Battery for ManyHawk to “Unrestricted” so GPS keeps working with the screen off.</p>

    <h3>About</h3>
    <p class="small muted">ManyHawk Strike, made for Steve. Your spots never leave this phone unless you back them up.<br>
    Charts and tides: © Toitū Te Whenua LINZ, CC BY 4.0. Not for navigation.<br>
    Weather: Open-Meteo.com, CC BY 4.0. Map: Leaflet.</p>`;

  const saveSettings = async () => {
    v.ldsKey = $('#ldsKey', body).value.trim(); v.chartLayerId = $('#layerId', body).value.trim(); v.basemapsKey = $('#bmKey', body).value.trim();
    v.turuaHigh = num($('#tHigh', body).value) ?? v.turuaHigh; v.turuaLow = num($('#tLow', body).value) ?? v.turuaLow;
    v.keepAwake = $('#awake', body).checked; v.light = $('#light', body).checked;
    await Settings.save(); applyScreen(); setBaseLayer();
  };
  $$('input', body).forEach(i => { if (i.type !== 'file') i.addEventListener('change', saveSettings); });
  $$('[data-layer]', body).forEach(b => b.onclick = async () => { v.layer = b.dataset.layer; await Settings.save(); setBaseLayer(); Views.settings(body, _, h2); });
  $('#backup', body).onclick = backupNow;
  $('#restore', body).onchange = async e => { const f = e.target.files[0]; if (f) { await restoreFrom(f); Views.settings(body, _, h2); } };
  $('#tidefile', body).onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const n = await Tides.importText(await f.text()); toast(`Loaded ${n} tides`); updateTideBar(); Weather.fillPending(); Views.settings(body, _, h2); }
    catch (err) { toast(err.message); }
  };
  $('#wx', body).onclick = async () => { await Weather.fillPending(true); Views.settings(body, _, h2); };
  $('#dl', body).onclick = () => downloadTiles(body);
};

/* ---------- Offline chart download ---------- */
function tileList() {
  const [[s, w], [n, e]] = CFG.bounds;
  const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
  const out = [];
  for (let z = CFG.minZoom; z <= CFG.maxZoom; z++)
    for (let x = lon2x(w, z); x <= lon2x(e, z); x++)
      for (let y = lat2y(n, z); y <= lat2y(s, z); y++) out.push({ z, x, y });
  return out;
}
async function downloadTiles(body) {
  if (!navigator.onLine) { toast('Needs internet (Wi-Fi at home)'); return; }
  const templates = [tileUrls.chart(), tileUrls.aerial()].filter(Boolean);
  if (!tileUrls.chart()) toast('No chart yet: saving aerial photos only', 3500);
  const list = tileList();
  const jobs = [];
  for (const tpl of templates) for (const t of list) jobs.push(tpl.replace('{z}', t.z).replace('{x}', t.x).replace('{y}', t.y));
  const cache = await caches.open('mh-tiles');
  const prog = $('#prog', body), bar = $('div', prog), txt = $('#progText', body);
  prog.hidden = false; $('#dl', body).disabled = true;
  let done = 0, ok = 0, i = 0;
  const worker = async () => {
    while (i < jobs.length) {
      const url = jobs[i++];
      try {
        if (!(await cache.match(url))) {
          const r = await fetch(url, { mode: 'no-cors' });
          if (r.ok || r.type === 'opaque') { await cache.put(url, r); ok++; }
        } else ok++;
      } catch (e) { /* skip */ }
      done++;
      if (done % 20 === 0 || done === jobs.length) { bar.style.width = (done / jobs.length * 100) + '%'; txt.textContent = `${done} of ${jobs.length} tiles`; }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  await DB.meta('tiles', { count: ok, at: Date.now() });
  toast(`Chart saved for offline: ${ok} tiles`);
  $('#dl', body).disabled = false;
}

/* ---------- Backup and restore ---------- */
const blobToDataURL = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
async function backupNow() {
  const photos = [];
  for (const p of await DB.all('photos')) photos.push({ id: p.id, data: await blobToDataURL(p.blob) });
  const data = { app: 'ManyHawk Strike', format: 1, exported: Date.now(), spots: await DB.all('spots'), catches: await DB.all('catches'), photos, settings: Settings.v };
  const name = `manyhawk-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'ManyHawk Strike backup' });
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); }
    await DB.meta('lastBackup', Date.now()); updateBanner(); toast('Backup made');
  } catch (e) { if (e.name !== 'AbortError') toast('Backup failed: ' + e.message); }
}
async function restoreFrom(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast('That is not a backup file'); return; }
  if (data.app !== 'ManyHawk Strike') { toast('That is not a ManyHawk backup'); return; }
  if (!(await confirmBox(`Restore ${data.spots.length} spots and ${data.catches.length} catches from ${fmtDate(data.exported)}? They are added to what is already here.`, 'Restore'))) return;
  for (const p of data.photos || []) { const b = await (await fetch(p.data)).blob(); await DB.put('photos', { id: p.id, blob: b }); }
  for (const s of data.spots) await DB.put('spots', s);
  for (const c of data.catches) await DB.put('catches', c);
  await drawSpots(); toast('Restored');
}

/* ---------- Screen options ---------- */
let wakeLock = null;
async function applyScreen() {
  document.body.classList.toggle('light', !!Settings.v.light);
  try {
    if (Settings.v.keepAwake && 'wakeLock' in navigator && document.visibilityState === 'visible') { if (!wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; } }
    else if (wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* not allowed right now */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { applyScreen(); updateTideBar(); Weather.fillPending(); } });

/* ---------- Start ---------- */
async function start() {
  const splashUntil = Date.now() + 1500;
  await DB.open();
  await Settings.load();
  await loadLocalChart();
  applyScreen();
  initMap();
  await drawSpots();
  Tides.load().then(() => { updateTideBar(); Weather.fillPending(); });
  setInterval(updateTideBar, 60000);
  setInterval(() => Weather.fillPending(), 15 * 60000);
  startGPS();
  updateBanner();
  $('#btnMark').onclick = markSpot;
  $('#btnCatch').onclick = () => openSheet('catch');
  $('.sheet-head .back').onclick = back;
  $$('#nav button').forEach(b => b.onclick = () => {
    const v = b.dataset.view;
    if (v === 'chart') { if (stack.length) history.go(-stack.length); else closeSheets(); }
    else if (stack.length) { pendingView = v; history.go(-stack.length); }
    else openSheet(v);
  });
  window.addEventListener('online', () => Weather.fillPending());
  map.on('zoomend', drawSpots);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  setTimeout(() => $('#splash').classList.add('gone'), Math.max(0, splashUntil - Date.now()));
  setTimeout(() => $('#splash').remove(), Math.max(0, splashUntil - Date.now()) + 800);
}
start().catch(e => { document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;inset:0;background:#041124;color:#fff;padding:30px;z-index:9999">Could not start: ${esc(e.message)}</div>`); });
