"""Transit lines with elevation, from the GTFS files the city lists in bake.json -> city/shapes.json

bake.json:  "gtfs": ["https://.../gtfs.zip", ...]   (tools/bake/world.sh downloads them to .geo/<city>/misc/gtfs_<n>.zip)
Rail, metro and tram routes are keyed by route_id, buses by their short name: a vehicle feed that reports the same
route_id has its trains drawn on these lines. Where OpenStreetMap maps the track a line follows as a tunnel or a
bridge, the line goes under the ground (flag 1: 12 m down for a metro, 8 m for other rail) or up on a viaduct
(flag 2: 6 m over the ground), as Boston's recipe does with its LiDAR."""
import sys, os, re, json, csv, io, zipfile, gzip, pickle, collections, numpy as np, shapely
from shapely import STRtree
from shapely.geometry import box
from scipy import ndimage
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import *

GEO, OUT = sys.argv[1:3]
_h = gzip.open(OUT + '/height.bin.gz').read()
if _h[:4] == b'LBH2':
    _n = GH * GW
    _z = np.frombuffer(_h, 'u1', _n, 4).astype('i4') | (np.frombuffer(_h, 'u1', _n, 4 + _n).astype('i4') << 8)
    _d = ((_z >> 1) ^ -(_z & 1)).astype('i2').astype('i4')
    HG = np.cumsum(np.cumsum(_d).astype('i2').astype('i4').reshape(GH, GW), axis=1).astype('i2') / 16
else:
    HG = np.frombuffer(_h, '<i2').reshape(GH, GW) / 16

def height(x, n):
    fx = np.clip((np.asarray(x) - GX0) / CELL, 0, GW - 1.001)
    fn = np.clip((np.asarray(n) - GN0) / CELL, 0, GH - 1.001)
    i, j = fx.astype(int), fn.astype(int); a, b = fx - i, fn - j
    return (HG[j, i] * (1 - a) + HG[j, i + 1] * a) * (1 - b) + (HG[j + 1, i] * (1 - a) + HG[j + 1, i + 1] * a) * b

LIMIT = box(X0 - 2000, N0 - 2000, X1 + 2000, N1 + 2000)
_L = pickle.load(open(GEO + '/osm/layers.pkl', 'rb')) if os.path.exists(GEO + '/osm/layers.pkl') else {}
FAM = {'subway': {'subway', 'light_rail'}, 'lightrail': {'light_rail', 'tram', 'subway'}, 'commuter': {'rail', 'light_rail', 'narrow_gauge'}}
TRK = {f: [(g, br, tn) for g, k, br, tn, *_ in _L.get('rail', []) if k in ks] for f, ks in FAM.items()}
TTR = {f: STRtree([t[0] for t in v]) for f, v in TRK.items() if v}
del _L
def flags(p, typ):
    """Underground and on-a-bridge, per sampled point, from the OSM track nearest to it."""
    u = np.zeros(len(p), bool); b = np.zeros(len(p), bool)
    if typ not in TTR: return u, b
    idx = TTR[typ].query_nearest(shapely.points(p), max_distance=22, all_matches=False)
    for i, k in idx.T: _, br, tn = TRK[typ][k]; u[i] = tn; b[i] = br and not tn
    u = ndimage.binary_closing(ndimage.binary_opening(u, iterations=1), iterations=3); b = ndimage.binary_closing(b, iterations=2) & ~u
    return u, b
rail, bus = {}, {}

def clip_ls(g):
    r = shapely.intersection(g, LIMIT)
    for p in shapely.get_parts(r):
        if p.geom_type == 'LineString' and p.length > 80:
            yield p
        elif p.geom_type in ('MultiLineString', 'GeometryCollection'):
            yield from clip_ls(p)

# GTFS route_type (basic and extended) -> how the line is drawn. Ferries and cable cars are left to their positions.
def kind(t):
    t = int(t or 3)
    if t in (0, 5, 12) or 900 <= t < 1000: return 'lightrail'
    if t == 1 or 400 <= t < 500: return 'subway'
    if t == 2 or 100 <= t < 200: return 'commuter'
    if t in (3, 11) or 200 <= t < 300 or 700 <= t < 900: return 'bus'
    return None
DEFAULT = dict(lightrail='#2a9d5c', subway='#d1495b', commuter='#7a5ea8')

def load_gtfs(zip_path):
    if not os.path.exists(zip_path): return
    z = zipfile.ZipFile(zip_path)
    if 'shapes.txt' not in z.namelist(): print('no shapes.txt in', zip_path, flush=True); return
    rd = lambda f: csv.DictReader(io.TextIOWrapper(z.open(f), 'utf-8-sig'))
    routes = {r['route_id']: r for r in rd('routes.txt')}
    # pick up to 2 representative shapes per (route_short_name, direction_id)
    by_rd = collections.defaultdict(collections.Counter)
    for t in rd('trips.txt'):
        sid = t.get('shape_id')
        if not sid or t['route_id'] not in routes: continue
        r = routes[t['route_id']]
        if not kind(r.get('route_type')): continue
        key = (r.get('route_short_name') or r.get('route_long_name') or t['route_id'], t.get('direction_id') or '0', t['route_id'])
        by_rd[key][sid] += 1
    want = collections.defaultdict(list)
    for (rname, d, rid), cnt in by_rd.items():
        top_sid = cnt.most_common(1)[0][0]
        want[top_sid].append((rname, int(d) if d.isdigit() else 0, rid))

    pts = collections.defaultdict(list)
    for r in rd('shapes.txt'):
        sid = r['shape_id']
        if sid in want:
            pts[sid].append((int(r['shape_pt_sequence']), float(r['shape_pt_lon']), float(r['shape_pt_lat'])))

    seen = collections.defaultdict(list)
    for sid, v in pts.items():
        if len(v) < 2: continue
        a = np.array(sorted(v))
        # quick bbox reject in degrees
        if a[:, 1].max() < W - 0.05 or a[:, 1].min() > E + 0.05 or a[:, 2].max() < S - 0.05 or a[:, 2].min() > N + 0.05:
            continue
        x, n = fwd(a[:, 1], a[:, 2])
        raw = shapely.LineString(np.column_stack([x, n]))
        for seg in clip_ls(raw):
            g = seg.simplify(4)
            for rname, d, rid in want[sid]:
                if any(g.hausdorff_distance(o) < 40 for o in seen[rname, d]) or len(seen[rname, d]) >= 3:
                    continue
                seen[rname, d].append(g)
                r = routes[rid]; mode = kind(r.get('route_type'))
                if mode != 'bus':
                    m = max(2, int(g.length / 40) + 1)
                    p = shapely.get_coordinates(shapely.line_interpolate_point(g, np.linspace(0, g.length, m)))
                    z = height(p[:, 0], p[:, 1]); u, b = flags(p, mode)
                    z = np.where(u, z - (12 if mode == 'subway' else 8), np.where(b, z + 6, z + 0.4))
                    yy = ndimage.gaussian_filter1d(z, 1.5, mode='nearest'); fl = u.astype(int) + 2 * b
                    col = '#' + r['route_color'] if re.fullmatch(r'[0-9A-Fa-f]{6}', r.get('route_color') or '') else DEFAULT[mode]
                    R = rail.setdefault(rid, dict(color=col, name=r.get('route_long_name') or r.get('route_short_name') or rid, type=mode, lines=[]))
                    R['lines'].append([round(float(val), 1) for row in zip(p[:, 0], -p[:, 1], yy, fl) for val in row])
                else:
                    coords = shapely.get_coordinates(g)
                    L_ = []
                    for cx, cy in coords:
                        L_ += [int(round(cx)), int(round(-cy)), -1]
                    bus.setdefault(rname, []).append([d] + L_)

import glob
for f in sorted(glob.glob(GEO + '/misc/gtfs_*.zip')): load_gtfs(f)

json.dump(dict(rail=rail, bus=bus), open(OUT + '/shapes.json', 'w'), separators=(',', ':'))
print('shapes baked:', len(rail), 'rail routes,', len(bus), 'bus routes', flush=True)
