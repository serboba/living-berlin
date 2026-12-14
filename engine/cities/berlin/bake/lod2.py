"""Berlin's official 3D building model (LoD2, CityGML) -> welded triangle meshes in the local frame, per engine tile.

  python lod2.py <GEO> [core|all|E0,N0,E1,N1]

Source: "3D-Gebaeudemodelle im Level of Detail 2 (LoD 2)", Senatsverwaltung fuer Stadtentwicklung, Bauen und Wohnen
Berlin, ATOM https://gdi.berlin.de/data/a_lod2/atom/ (1 x 1 km UTM tiles, CityGML 1.0, EPSG:25833 + DHHN2016),
licence Datenlizenz Deutschland - Zero - 2.0. Untextured; roofs are generalised standard roof forms.

One tile at a time: download the zip (~3-7 MB) to <GEO>/lod2/raw, stream the CityGML out of it, triangulate every
Wall/Roof/OuterCeiling polygon (ground and closure faces are dropped: nobody sees a building from below, and closure
faces are virtual), weld, and write <GEO>/lod2/u/<E>_<N>.pkl = {(tx, ty): [building, ...]} keyed by the engine tile
that holds the building's centre. The raw zip is deleted once read, so the whole city never sits on disk.
A building is a dict: id, fn (AdV function code), roof (AdV roof type), h (measured height), g (ground, DHHN m),
v float32 (n, 3) local x, n and metres above its own ground, f int32 (m, 3). Bridges (function 53001_*) are skipped:
they are flat slabs that would cover the bridge decks the ground tiles already draw.
"""
import sys, os, io, time, pickle, zipfile, urllib.request, urllib.error, collections
import xml.etree.ElementTree as ET
import numpy as np, mapbox_earcut as earcut
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from utm import utm33_to_lonlat
from geo import fwd, TILE

ATOM = 'https://gdi.berlin.de/data/a_lod2/atom/'
UA = 'living-berlin-bake/0.1 (open-data bake; one request at a time)'
GEO = sys.argv[1]; AREA = sys.argv[2] if len(sys.argv) > 2 else 'core'
RAW, OUT = f'{GEO}/lod2/raw', f'{GEO}/lod2/u'
os.makedirs(RAW, exist_ok=True); os.makedirs(OUT, exist_ok=True)
# core: the 1 km tiles over Mitte, Tiergarten, Kreuzberg, Friedrichshain and Prenzlauer Berg (and their seams)
if AREA == 'core': E0, N0, E1, N1 = 385, 5815, 397, 5825
elif AREA == 'all': E0, N0, E1, N1 = 369, 5799, 415, 5838     # the Land's bounding box; tiles outside Berlin answer 404
else: E0, N0, E1, N1 = (int(v) for v in AREA.split(','))
G = '{http://www.opengis.net/gml}'; B = '{http://www.opengis.net/citygml/building/1.0}'
KIND = {B + 'WallSurface': 0, B + 'RoofSurface': 1, B + 'OuterCeilingSurface': 1}
SKIP = {B + 'GroundSurface', B + 'ClosureSurface', B + 'OuterFloorSurface'}
t0 = time.time()
def log(*a): print(f'[{time.time() - t0:7.1f}]', *a, flush=True)


def ring(pl):
    v = np.array(pl.text.split(), 'f8').reshape(-1, 3)
    if len(v) > 1 and np.allclose(v[0], v[-1]): v = v[:-1]
    return v


def tri_polygon(rings):
    """Triangles (k, 3, 3) of one planar polygon with holes, wound counter-clockwise about its Newell normal."""
    ext = rings[0]
    if len(ext) < 3: return None
    a, b = ext, np.roll(ext, -1, 0)
    n = np.array([((a[:, 1] - b[:, 1]) * (a[:, 2] + b[:, 2])).sum(), ((a[:, 2] - b[:, 2]) * (a[:, 0] + b[:, 0])).sum(), ((a[:, 0] - b[:, 0]) * (a[:, 1] + b[:, 1])).sum()])
    l = np.linalg.norm(n)
    if l < 1e-9: return None
    n /= l
    if len(rings) == 1 and len(ext) == 3: return ext[None]
    if len(rings) == 1 and len(ext) == 4:
        t = ext[[0, 1, 2, 0, 2, 3]].reshape(2, 3, 3)
    else:
        up = np.array([0., 0., 1.]) if abs(n[2]) < .9 else np.array([1., 0., 0.])
        u = np.cross(up, n); u /= np.linalg.norm(u); w = np.cross(n, u)
        pts = np.concatenate(rings); p2 = np.column_stack([pts @ u, pts @ w])
        idx = earcut.triangulate_float64(p2, np.cumsum([len(r) for r in rings]).astype('u4')).reshape(-1, 3)
        if not len(idx): return None
        t = pts[idx]
    c = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]) @ n
    return np.where((c < 0)[:, None, None], t[:, ::-1], t)


def building(el):
    fn = el.findtext(f'.//{B}function') or ''
    if fn.startswith('53001_'): return None
    hs = [float(h.text) for h in el.iter(B + 'measuredHeight') if h.text]
    tris, ground = [], np.inf
    for s in el.iter():
        if s.tag in SKIP:
            for pl in s.iter(G + 'posList'): ground = min(ground, float(np.array(pl.text.split(), 'f8')[2::3].min()))
            continue
        if s.tag not in KIND: continue
        for poly in s.iter(G + 'Polygon'):
            rs = [ring(pl) for part in (poly.findall(f'{G}exterior') + poly.findall(f'{G}interior')) for pl in part.iter(G + 'posList')]
            if not rs: continue
            t = tri_polygon(rs)
            if t is not None: tris.append(t)
    if not tris: return None
    T = np.concatenate(tris).reshape(-1, 3)
    if not np.isfinite(ground): ground = T[:, 2].min()
    lon, lat = utm33_to_lonlat(T[:, 0], T[:, 1]); x, n = fwd(lon, lat)
    P = np.column_stack([x, n, T[:, 2] - ground])
    key = np.round(P * 16).astype('i8'); u, inv = np.unique(key, axis=0, return_inverse=True); f = inv.reshape(-1, 3)
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    if len(f) < 2: return None
    return dict(id=el.get(G + 'id'), fn=fn, roof=el.findtext(f'.//{B}roofType') or '', h=max(hs) if hs else float(u[:, 2].max() / 16),
                g=float(ground), v=(u / 16.0).astype('f4'), f=f.astype('i4'))


def parse(zpath):
    out = collections.defaultdict(list); nb = 0
    with zipfile.ZipFile(zpath) as z:
        name = next(n for n in z.namelist() if n.lower().endswith(('.xml', '.gml')))
        with z.open(name) as fh:
            depth = 0
            for ev, el in ET.iterparse(fh, events=('start', 'end')):
                if el.tag != B + 'Building': continue
                if ev == 'start': depth += 1; continue
                depth -= 1
                if depth: continue
                b = building(el); el.clear()
                if b is None: continue
                c = b['v'][:, :2].mean(0); out[(int(c[0] // TILE), int(c[1] // TILE))].append(b); nb += 1
    return dict(out), nb


def get(url, path):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    for k in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as r, open(path + '.part', 'wb') as f:
                while True:
                    b = r.read(1 << 20)
                    if not b: break
                    f.write(b)
            os.replace(path + '.part', path); return True
        except urllib.error.HTTPError as e:
            if e.code == 404: return False
            err = e
        except Exception as e: err = e
        log('retry', url, err); time.sleep(10 * (k + 1))
    raise SystemExit(f'could not fetch {url}')


if __name__ == '__main__':
    tiles = [(e, n) for n in range(N0, N1 + 1) for e in range(E0, E1 + 1)]
    done = nb_all = 0
    for e, n in tiles:
        dst = f'{OUT}/{e}_{n}.pkl'
        if os.path.exists(dst) or os.path.exists(dst + '.none'): done += 1; continue
        z = f'{RAW}/LoD2_{e}_{n}.zip'
        if not os.path.exists(z) and not get(f'{ATOM}LoD2_{e}_{n}.zip', z):
            open(dst + '.none', 'w').close(); continue
        try: T, nb = parse(z)
        except (zipfile.BadZipFile, StopIteration, ET.ParseError) as ex:
            log('bad tile', e, n, ex); os.remove(z); continue
        with open(dst + '.tmp', 'wb') as f: pickle.dump(T, f, protocol=5)
        os.replace(dst + '.tmp', dst); os.remove(z); done += 1; nb_all += nb
        log(f'{e}_{n}', nb, 'buildings', sum(len(b['f']) for v in T.values() for b in v), 'tris', f'({done}/{len(tiles)})')
        time.sleep(0.5)
    log('lod2 done', done, 'tiles', nb_all, 'new buildings')
