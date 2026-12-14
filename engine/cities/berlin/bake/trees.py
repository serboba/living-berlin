"""Berlin's street and park trees (Baumbestand Berlin) -> <GEO>/trees.npz for the bake.

  python trees.py <GEO>

Source: Baumbestand Berlin, Strassen- und Anlagenbaeume, WFS https://gdi.berlin.de/services/wfs/baumbestand
(Senatsverwaltung fuer Mobilitaet, Verkehr, Klimaschutz und Umwelt; Datenlizenz Deutschland - Zero - 2.0), about
960,000 trees with height and crown diameter. Paged one request at a time as CSV with only the columns used, sorted by
gisid so paging is stable, with a pause between pages, as tools/build-trees.ts in the classic app does.
Output arrays (one row per tree, local frame): x, n (m), h (height m, 0 = unknown), c (crown diameter m, 0 = unknown),
street (1 street tree, 0 park tree). The bake (tools/bake/bake.py) puts them in the 't' tiles in place of OpenStreetMap
tree nodes and keeps its procedural canopy for woods the register does not list.
"""
import sys, os, io, csv, re, time, urllib.request, urllib.parse
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from utm import utm33_to_lonlat
from geo import fwd

WFS = 'https://gdi.berlin.de/services/wfs/baumbestand'
UA = 'living-berlin-bake/0.1 (open-data bake; one request at a time)'
LAYERS = [('baumbestand:strassenbaeume', 1), ('baumbestand:anlagenbaeume', 0)]
PAGE, PAUSE = 50000, 1.5
GEO = sys.argv[1]; OUT = f'{GEO}/trees.npz'
csv.field_size_limit(1 << 24)


def page(layer, start):
    q = urllib.parse.urlencode(dict(SERVICE='WFS', VERSION='2.0.0', REQUEST='GetFeature', TYPENAMES=layer, OUTPUTFORMAT='csv',
                                    PROPERTYNAME='gisid,baumhoehe,kronedurch,geom', SORTBY='gisid', COUNT=PAGE, STARTINDEX=start))
    for k in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(f'{WFS}?{q}', headers={'User-Agent': UA}), timeout=300) as r:
                t = r.read().decode('utf-8-sig')
            if not t.startswith('FID,'): raise ValueError(t[:200])
            return list(csv.DictReader(io.StringIO(t)))
        except Exception as e:
            print('retry', layer, start, e, flush=True); time.sleep(10 * (k + 1))
    raise SystemExit(f'WFS failed for {layer} at {start}')


def num(s):
    try: v = float(s); return v if np.isfinite(v) and v > 0 else 0.0
    except Exception: return 0.0


if __name__ == '__main__':
    if os.path.exists(OUT): print('trees: have', OUT); sys.exit(0)
    E, N, H, C, S = [], [], [], [], []
    t0 = time.time()
    for layer, street in LAYERS:
        start = 0
        while True:
            rows = page(layer, start)
            for r in rows:
                m = re.match(r'POINT \(([-\d.]+) ([-\d.]+)\)', r.get('geom') or '')
                if not m or re.fullmatch(r'0+_0+', r.get('gisid') or ''): continue
                E.append(float(m.group(1))); N.append(float(m.group(2))); H.append(num(r.get('baumhoehe'))); C.append(num(r.get('kronedurch'))); S.append(street)
            print(f'  {layer}: {start + len(rows)} rows, {len(E)} trees ({time.time() - t0:.0f} s)', flush=True)
            if len(rows) < PAGE: break
            start += PAGE; time.sleep(PAUSE)
    if len(E) < 100000: raise SystemExit(f'only {len(E)} trees: the WFS answered, but not with the full register')
    lon, lat = utm33_to_lonlat(np.array(E), np.array(N)); x, n = fwd(lon, lat)
    # heights over 45 m and crowns over 30 m are typing errors in the register (Berlin's tallest street trees are ~35 m)
    h = np.array(H); h[h > 45] = 0; c = np.array(C); c[c > 30] = 0
    np.savez_compressed(OUT + '.tmp.npz', x=x.astype('f4'), n=n.astype('f4'), h=h.astype('f4'), c=c.astype('f4'), street=np.array(S, 'u1'))
    os.replace(OUT + '.tmp.npz', OUT)
    print('trees:', len(x), 'with height', int((h > 0).sum()), 'with crown', int((c > 0).sum()), flush=True)
