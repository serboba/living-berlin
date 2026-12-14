"""Gather Berlin's measured building meshes into the bake's per-tile input, <GEO>/mesh/<tx>_<ty>.pkl.

  python meshes.py <GEO>

Inputs: <GEO>/lod2/u/*.pkl (lod2.py) and <GEO>/landmarks.pkl (landmarks.py), either may be missing.
A LoD2 building is dropped where a landmark model replaces it: the model names its LoD2 ids, and anything whose centre
lies inside a landmark's outline goes too. The bake (tools/bake/bake.py) draws these meshes first and leaves out every
Overture or OpenStreetMap footprint they cover, so the official model and the worldwide data meet without doubles.

Record (the bake's generic mesh input): name, v float32 (n, 3) local x, n and metres above the building's ground,
f int32 (m, 3), cls (a building class for the procedural style), keep (draw the real form at every distance), and for
landmarks mat uint8 (n,) surface material and rgb uint8 (n, 3).
"""
import sys, os, glob, pickle, collections
import numpy as np, shapely
from geo import TILE

GEO = sys.argv[1]
os.makedirs(f'{GEO}/mesh', exist_ok=True)
for f in glob.glob(f'{GEO}/mesh/*.pkl'): os.remove(f)
LM = pickle.load(open(f'{GEO}/landmarks.pkl', 'rb')) if os.path.exists(f'{GEO}/landmarks.pkl') else []
drop_ids = set().union(*[l['lod2'] for l in LM]) if LM else set()
outl = shapely.union_all([l['outline'].buffer(1.5) for l in LM]) if LM else None
if outl is not None: shapely.prepare(outl)


def cls_of(fn):
    """AdV building function (ALKIS Gebaeudefunktion) -> the class names the bake's style() knows."""
    c = fn.split('_')[-1] if fn else ''
    if not c.isdigit(): return ''
    k = int(c)
    if 1000 <= k < 2000: return 'residential'
    if k in (2020, 2030, 2050, 2051, 2052, 2053, 2054, 2055, 2056, 2070, 2071, 2072, 2073, 2074, 2080, 2081, 2090, 2091, 2092, 2093, 2094): return 'commercial'
    if 2000 <= k < 3000: return 'industrial' if (2100 <= k < 2200 or 2400 <= k < 2900) else 'commercial'
    if 3040 <= k < 3050: return 'church'
    if 3020 <= k < 3030: return 'school'
    if 3030 <= k < 3040: return 'museum'
    if 3050 <= k < 3060: return 'hospital'
    if 3000 <= k < 4000: return 'civic'
    return ''


T = collections.defaultdict(list); n_l2 = n_drop = 0; seen = set()
for p in sorted(glob.glob(f'{GEO}/lod2/u/*.pkl')):
    for key, bs in pickle.load(open(p, 'rb')).items():
        for b in bs:
            if b['id'] in seen: continue
            seen.add(b['id'])
            c = b['v'][:, :2].mean(0)
            if b['id'] in drop_ids or (outl is not None and outl.contains(shapely.Point(c))): n_drop += 1; continue
            T[key].append(dict(name='', v=b['v'], f=b['f'], cls=cls_of(b['fn']), keep=False, src='lod2', id=b['id'], roof=b['roof']))
            n_l2 += 1
for l in LM:
    c = l['v'][:, :2].mean(0)
    T[(int(c[0] // TILE), int(c[1] // TILE))].append(dict(name=l['name'], v=l['v'], f=l['f'], cls='landmark', keep=True, src='landmark', id=l['key'],
                                                          mat=l['mat'], rgb=l['rgb'], outline=l['outline']))
for k, v in T.items(): pickle.dump(v, open(f'{GEO}/mesh/{k[0]}_{k[1]}.pkl', 'wb'), protocol=5)
print(f'meshes: {n_l2} LoD2 buildings ({n_drop} replaced by landmarks), {len(LM)} landmarks, {len(T)} tiles', flush=True)
