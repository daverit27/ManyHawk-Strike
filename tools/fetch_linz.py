"""Download LINZ chart NZ 533 and Thames tide predictions, and turn the chart into map tiles.

Runs on GitHub Actions (see .github/workflows/fetch-linz.yml). Writes:
  tides/Thames <year>.csv
  chart/{z}/{x}/{y}.png        (XYZ web map tiles of chart NZ 533)
  chart/chart.json             (what was built, used by the app)
  tools/fetch-report.md        (what was found, for checking)
Both sources are (c) Toitu Te Whenua LINZ, CC BY 4.0. The chart is not for navigation.
"""
import json, os, re, subprocess, urllib.parse, urllib.request

UA = {'User-Agent': 'Mozilla/5.0 (ManyHawk-Strike fetch script)'}
CHART_PAGE = 'https://charts.linz.govt.nz/charts/paper-chart/nz533'
TIDE_PAGES = ['https://www.linz.govt.nz/node/10906', 'https://www.linz.govt.nz/sea/tides/tide-predictions']
YEARS = [2026, 2027]
ZOOMS = os.environ.get('ZOOMS', '9-15')
report = []

def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=180) as r:
        return r.geturl(), r.read()

def links(page_url):
    try:
        final, html = get(page_url)
    except Exception as e:
        report.append(f'- Could not open {page_url}: {e}')
        return []
    hrefs = re.findall(r'href=["\']([^"\']+)["\']', html.decode('utf-8', 'replace'))
    return [urllib.parse.urljoin(final, h) for h in hrefs]

def fetch_tides():
    found = {}
    for page in TIDE_PAGES:
        for h in links(page):
            name = urllib.parse.unquote(h).lower()
            for y in YEARS:
                if 'thames' in name and str(y) in name and name.endswith('.csv'):
                    found.setdefault(y, h)
    for y in YEARS:
        candidates = [found[y]] if y in found else []
        candidates.append(f'https://static.charts.linz.govt.nz/tide-tables/maj-ports/csv/Thames%20{y}.csv')
        for url in candidates:
            try:
                _, data = get(url.replace(' ', '%20'))
                text = data.decode('utf-8-sig', 'replace')
                if not re.search(r'^\s*\d{1,2},\s*\w+,\s*\d{1,2},\s*\d{4},', text, re.M):
                    report.append(f'- {url}: downloaded but does not look like a tide CSV')
                    continue
                os.makedirs('tides', exist_ok=True)
                with open(f'tides/Thames {y}.csv', 'w', newline='') as f:
                    f.write(text)
                head = '\n'.join(text.splitlines()[:4])
                report.append(f'- Tides {y}: saved from {url}\n\n```\n{head}\n```')
                break
            except Exception as e:
                report.append(f'- Tides {y}: {url} failed: {e}')

def run(cmd):
    print('+', ' '.join(cmd), flush=True)
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout

def fetch_chart():
    all_links = links(CHART_PAGE)
    cands = [h for h in all_links if re.search(r'\.(tiff?|zip)($|\?)', h, re.I)
             or re.search(r'download|/files/|533', h, re.I)]
    report.append('- Chart page candidate links:\n' + '\n'.join(f'  - {h}' for h in dict.fromkeys(cands)) if cands
                  else f'- Chart page had no candidate links ({len(all_links)} links in total)')
    tifs = [h for h in cands if re.search(r'\.tiff?($|\?)', h, re.I)] or \
           [h for h in cands if re.search(r'533.*\.zip($|\?)', h, re.I)]
    if not tifs:
        return
    url = tifs[0]
    _, data = get(url)
    if url.lower().split('?')[0].endswith('.zip'):
        import io, zipfile
        z = zipfile.ZipFile(io.BytesIO(data))
        names = [n for n in z.namelist() if re.search(r'\.tiff?$', n, re.I)]
        report.append(f'- Zip contents: {z.namelist()}')
        data = z.read(names[0])
    with open('/tmp/nz533.tif', 'wb') as f:
        f.write(data)
    report.append(f'- Chart downloaded from {url} ({len(data) // 1024} KB)')
    info = json.loads(run(['gdalinfo', '-json', '/tmp/nz533.tif']))
    wkt = (info.get('coordinateSystem') or {}).get('wkt', '')
    gt = info.get('geoTransform')
    report.append(f'- Size {info.get("size")}, bands {len(info.get("bands", []))}, '
                  f'georeferenced: {"yes" if wkt and gt else "NO"}')
    if not (wkt and gt):
        report.append('- The TIFF has no map position, so it cannot be turned into tiles automatically.')
        return
    src = '/tmp/nz533.tif'
    if any(b.get('colorInterpretation') == 'Palette' for b in info.get('bands', [])):
        run(['gdal_translate', '-expand', 'rgba', src, '/tmp/nz533_rgba.tif'])
        src = '/tmp/nz533_rgba.tif'
    run(['gdalwarp', '-t_srs', 'EPSG:3857', '-r', 'bilinear', '-dstalpha', '-overwrite', src, '/tmp/nz533_3857.tif'])
    run(['gdal2tiles.py', '--xyz', '-z', ZOOMS, '-w', 'none', '-r', 'bilinear', '--processes=4',
         '/tmp/nz533_3857.tif', 'chart'])
    w = json.loads(run(['gdalinfo', '-json', '/tmp/nz533_3857.tif']))
    ext = w['wgs84Extent']['coordinates'][0]
    lons = [p[0] for p in ext]; lats = [p[1] for p in ext]
    n = sum(len([f for f in fs if f.endswith('.png')]) for _, _, fs in os.walk('chart'))
    meta = {'name': 'Chart NZ 533 Firth of Thames', 'source': url, 'zooms': ZOOMS,
            'bounds': [[min(lats), min(lons)], [max(lats), max(lons)]], 'tiles': n,
            'licence': 'CC BY 4.0, Toitu Te Whenua Land Information New Zealand. Not for navigation.'}
    with open('chart/chart.json', 'w') as f:
        json.dump(meta, f, indent=1)
    report.append(f'- Built {n} tiles, bounds {meta["bounds"]}')

if __name__ == '__main__':
    for step in (fetch_tides, fetch_chart):
        try:
            step()
        except Exception as e:
            report.append(f'- {step.__name__} failed: {e}')
    with open('tools/fetch-report.md', 'w') as f:
        f.write('# LINZ fetch report\n\n' + '\n'.join(report) + '\n')
    print('\n'.join(report))
