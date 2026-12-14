"""Berlin's curated landmark models -> <GEO>/landmarks.pkl and <GEO>/labels.json for the bake.

  python landmarks.py <landmarks3d.bin.gz> <GEO>

The models come from the classic Living Berlin app (tools/build-landmarks3d.ts there, format in shared/landmarks3d.ts):
OpenStreetMap building:parts with procedural domes and spires, Berlin's official LoD2 model where OSM's parts are
incomplete, and documented dimensions for the few elements neither maps (Victoria on the Siegessaeule, the Quadriga,
the Fernsehturm's shaft). Each vertex carries an sRGB colour and a surface material (masonry, copper, gold, glass,
lit glass, steel, beacon, blue glass, brick, concrete), which the bake keeps (building style 10 + material, colour as
RGB565), so the Dom's domes are verdigris, the Neue Synagoge's dome gilded and the Fernsehturm's sphere steel.

Each record: key, name, wikidata, v float32 (n, 3) local x, n and metres above the landmark's ground, f int32 (m, 3),
mat uint8 (n,), rgb uint8 (n, 3), outline (shapely, local), lod2 (set of LoD2 gml:ids the model replaces), top.
labels.json lists one label per landmark at the centre of its model, so the map's names sit on the right building.
"""
import sys, os, json, gzip, struct, pickle
import numpy as np, shapely
from shapely.geometry import Polygon
from geo import fwd

SRC, GEO = sys.argv[1], sys.argv[2]
b = gzip.open(SRC).read()
assert b[:4] == b'LBL1', 'not a landmarks3d file'
hl = struct.unpack_from('<I', b, 4)[0]
H = json.loads(b[8:8 + hl].decode('utf8'))
o = 8 + (hl + 3) // 4 * 4
S = H['posScale']
out, labels = [], []
for lm in H['landmarks']:
    n, m = lm['vertices'], lm['triangles']
    pos = np.frombuffer(b, '<i2', n * 4, o).reshape(n, 4); o += n * 8
    o += n * 4  # normals: the engine derives them from screen-space derivatives
    col = np.frombuffer(b, 'u1', n * 4, o).reshape(n, 4); o += n * 4
    idx = np.frombuffer(b, '<u4', m * 3, o).reshape(m, 3); o += m * 12
    ox, on = (float(v) for v in fwd(*lm['origin']))
    v = np.column_stack([pos[:, 0] / S + ox, pos[:, 1] / S + on, pos[:, 2] / S]).astype('f4')
    rings = [Polygon(np.column_stack(fwd(np.array(r)[:, 0], np.array(r)[:, 1]))) for r in lm.get('outline') or [] if len(r) >= 3]
    rings = [r if r.is_valid else r.buffer(0) for r in rings]
    ol = shapely.union_all(rings) if rings else shapely.convex_hull(shapely.multipoints(v[:, :2]))
    out.append(dict(key=lm['key'], name=lm['name'], wikidata=lm.get('wikidata', ''), v=v, f=idx.astype('i4'), mat=col[:, 3].copy(),
                    rgb=col[:, :3].copy(), outline=ol, lod2=set(lm.get('lod2Ids') or []), top=float(lm['top'])))
    c = ol.representative_point() if ol.area > 50 else shapely.Point(v[:, :2].mean(0))
    labels.append(dict(n=lm['name'].split(' (')[0], wd=lm.get('wikidata', ''), x=round(c.x), y=round(c.y), a=round(max(ol.area, 1)), top=round(lm['top']),
                       r=[[round(x, 1), round(y, 1)] for x, y in (max(shapely.get_parts(ol), key=lambda p: p.area).exterior.coords if ol.geom_type in ('Polygon', 'MultiPolygon') else [])]))
assert o == len(b), f'size mismatch {o} != {len(b)}'
pickle.dump(out, open(f'{GEO}/landmarks.pkl', 'wb'), protocol=5)
json.dump(labels, open(f'{GEO}/labels.json', 'w'), ensure_ascii=False)
print('landmarks:', len(out), ', '.join(f"{r['key']} {len(r['f'])}" for r in out), flush=True)
