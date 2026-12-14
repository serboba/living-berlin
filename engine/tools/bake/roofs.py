"""Building parts and roof shapes for the bake, after OpenStreetMap's Simple 3D Buildings
(https://wiki.openstreetmap.org/wiki/Simple_3D_Buildings): height, min_height, building:levels, building:min_level,
roof:shape, roof:height, roof:levels, roof:orientation, roof:direction, and the colour and material tags.

part_mesh() returns the walls and the roof of one footprint as separate pieces, so a roof can carry its own material
(a copper dome, a slate spire) while the walls keep their procedural facade.

Roofs over a footprint's oriented bounding box (gabled, hipped, half-hipped, gambrel, mansard, saltbox, skillion,
round) are the lower envelope of a few planes, z = eave + min_i(plane_i): concave profiles are exactly the minimum of
their chords. Each plane's facet is the footprint clipped to where that plane is lowest, so any footprint shape gets a
watertight roof, and the walls rise to meet it (the gable ends). Pyramidal and conical roofs are fans to the apex,
domes and onions are rings scaled toward the centre; both work for any footprint that is star-shaped about its centre.
"""
import math, re
import numpy as np, shapely, mapbox_earcut as earcut
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

LEVEL = 3.2


def num(s):
    if s is None: return None
    if isinstance(s, (int, float)): return float(s) if math.isfinite(s) else None
    m = re.search(r'-?\d+(?:[.,]\d+)?', str(s))
    if not m: return None
    v = float(m.group(0).replace(',', '.'))
    if re.search(r"(ft|feet|')\s*$", str(s).strip()): v *= 0.3048
    return v


ALIAS = {'half_hipped': 'half-hipped', 'halfhipped': 'half-hipped', 'pyramid': 'pyramidal', 'spire': 'cone', 'conical': 'cone', 'domed': 'dome',
         'flat_roof': 'flat', 'shed': 'skillion', 'mono-pitched': 'skillion', 'monopitch': 'skillion', 'side-hipped': 'hipped', 'side_hipped': 'hipped',
         'crosspitched': 'hipped', 'cross_gabled': 'gabled', 'barrel': 'round', 'arched': 'round', 'onion_dome': 'onion', 'tented': 'pyramidal',
         'many': 'hipped', 'sawtooth': 'flat', 'butterfly': 'flat', 'quadruple_saltbox': 'hipped', 'double_saltbox': 'gabled'}
SHAPES = {'flat', 'gabled', 'hipped', 'half-hipped', 'gambrel', 'mansard', 'saltbox', 'skillion', 'round', 'pyramidal', 'cone', 'dome', 'onion'}


def shape_of(s):
    s = (s or '').strip().lower().replace(' ', '_')
    s = ALIAS.get(s, s)
    return s if s in SHAPES else ('flat' if not s else 'gabled')


def dims(tags, h_default=None):
    """(min_height, wall top, roof top, roof height, shape) in metres above the building's ground, or None."""
    sh = shape_of(tags.get('roof:shape'))
    top = num(tags.get('height'))
    lv, mlv, rlv = num(tags.get('building:levels')), num(tags.get('building:min_level')), num(tags.get('roof:levels'))
    rh = num(tags.get('roof:height'))
    if rh is None and rlv and sh != 'flat': rh = rlv * LEVEL * 0.9
    if top is None and lv is not None: top = lv * LEVEL + (rh or 0) + (0.8 if sh == 'flat' else 0)
    if top is None: top = h_default
    if top is None: return None
    mh = num(tags.get('min_height'))
    if mh is None and mlv: mh = mlv * LEVEL
    mh = max(0.0, mh or 0.0)
    top = float(np.clip(top, 1.0, 400.0))
    if mh >= top - 0.3: mh = max(0.0, top - 1.0)
    return mh, top, sh, rh


def roof_height_default(sh, a, b):
    """a, b: the half length and half width of the footprint's oriented box."""
    w = 2 * b
    return {'dome': b, 'onion': b * 1.5, 'cone': w * 1.4, 'pyramidal': w * 0.55, 'round': b * 0.8, 'skillion': min(w * 0.25, 3.0),
            'gambrel': min(w * 0.45, 6.0), 'mansard': min(w * 0.4, 5.0)}.get(sh, min(w * 0.38, 4.5))


def obb(p):
    r = shapely.minimum_rotated_rectangle(p)
    if r.geom_type != 'Polygon': return None
    c = np.asarray(orient(r).exterior.coords)[:4, :2]
    e1, e2 = c[1] - c[0], c[2] - c[1]; l1, l2 = np.hypot(*e1), np.hypot(*e2)
    if l1 < 1e-6 or l2 < 1e-6: return None
    u = e1 / l1 if l1 >= l2 else e2 / l2
    return c.mean(0), u, np.array([-u[1], u[0]]), max(l1, l2) / 2, min(l1, l2) / 2


def planes(sh, a, b, rh):
    """Planes (k0, ku, kw): height above the eave k0 + ku*du + kw*dw in the box frame (du along the ridge, half
    length a, half width b). The roof is their lower envelope, clipped to [0, rh]."""
    s = rh / b
    if sh == 'skillion': return [(rh / 2, 0.0, -rh / (2 * b))]
    if sh == 'saltbox': return [(rh, 0.0, -s), (rh, 0.0, 0.55 * s)]
    if sh == 'round':
        k = 6; x = np.linspace(-1, 1, k + 1); z = np.sqrt(np.maximum(0, 1 - x * x)) * rh; P = []
        for i in range(k):
            m = (z[i + 1] - z[i]) / ((x[i + 1] - x[i]) * b); P.append((z[i] - m * x[i] * b, 0.0, m))
        return P
    if sh == 'gambrel': return [(rh, 0.0, -0.6 * s), (rh, 0.0, 0.6 * s), (2 * rh, 0.0, -2 * s), (2 * rh, 0.0, 2 * s)]
    if sh == 'mansard':
        return [(2.2 * rh, 0.0, -2.2 * s), (2.2 * rh, 0.0, 2.2 * s), (2.2 * s * a, -2.2 * s, 0.0), (2.2 * s * a, 2.2 * s, 0.0),
                (1.25 * rh, 0.0, -0.35 * s), (1.25 * rh, 0.0, 0.35 * s), (1.25 * rh - 0.35 * s * (b - a), -0.35 * s, 0.0), (1.25 * rh - 0.35 * s * (b - a), 0.35 * s, 0.0)]
    P = [(rh, 0.0, -s), (rh, 0.0, s)]
    if sh in ('hipped', 'pyramidal'): P += [(s * a, -s, 0.0), (s * a, s, 0.0)]
    elif sh == 'half-hipped': P += [(0.5 * rh + 2 * s * a, -2 * s, 0.0), (0.5 * rh + 2 * s * a, 2 * s, 0.0)]
    return P


def _tri(rings):
    v = np.concatenate(rings); t = earcut.triangulate_float64(v, np.cumsum([len(r) for r in rings]).astype('u4')).reshape(-1, 3)
    if len(t):
        A = v[t]; cr = (A[:, 1, 0] - A[:, 0, 0]) * (A[:, 2, 1] - A[:, 0, 1]) - (A[:, 1, 1] - A[:, 0, 1]) * (A[:, 2, 0] - A[:, 0, 0])
        t = np.where((cr < 0)[:, None], t[:, ::-1], t)
    return v, t


def _rings(p):
    p = orient(p)
    return [np.asarray(p.exterior.coords)[:-1, :2]] + [np.asarray(r.coords)[:-1, :2] for r in p.interiors]


def walls(rings, zb, tops):
    """Vertical walls of rings (each with a top height per vertex) from zb up."""
    V, I, n = [], [], 0
    for r, t in zip(rings, tops):
        k = len(r)
        if k < 2: continue
        V.append(np.column_stack([r, np.full(k, zb)])); V.append(np.column_stack([r, t]))
        j = (np.arange(k) + 1) % k; a = np.arange(k)
        I.append(np.column_stack([n + a, n + j, n + k + a, n + j, n + k + j, n + k + a]).reshape(-1)); n += 2 * k
    if not V: return None
    return np.concatenate(V), np.concatenate(I)


def cap(p, z):
    rings = _rings(p); v, t = _tri(rings)
    if not len(t): return None
    return np.column_stack([v, np.full(len(v), z)]), t.reshape(-1)


def _merge(parts):
    parts = [m for m in parts if m is not None]
    if not parts: return None
    V, I, n = [], [], 0
    for v, i in parts: V.append(v); I.append(np.asarray(i).reshape(-1) + n); n += len(v)
    return np.concatenate(V), np.concatenate(I)


def _star(r, c):
    """Is ring r (counter-clockwise) star-shaped about c, so a fan or a lathe to c covers it without folds?"""
    a, b = r - c, np.roll(r, -1, 0) - c
    return bool(np.all(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0] > -1e-6))


def part_mesh(p, zb, mh, top, sh, rh=None, orientation=None, direction=None, below=4.0):
    """Walls and roof of one footprint polygon p (local metres). zb: ground; mh, top: min_height and total height above
    it. Returns (walls, roof), each (V (n, 3), I (m,)) or None; the roof is None for a flat top (in the walls mesh)."""
    p = orient(p.simplify(0.05) if len(p.exterior.coords) > 8 else p)
    if not p.is_valid or p.area < 0.5: return None, None
    z_lo = zb + mh - (below if mh <= 0.01 else 0.0)
    rings = _rings(p)
    o = obb(p)
    if sh == 'flat' or o is None:
        return _merge([walls(rings, z_lo, [np.full(len(r), zb + top) for r in rings]), cap(p, zb + top)]), None
    c, u, w, a, b = o
    if orientation == 'across' and sh not in ('pyramidal', 'cone', 'dome', 'onion'): u, w, a, b = w, -u, b, a
    if direction is not None and sh == 'skillion':
        d = num(direction) if num(direction) is not None else {'n': 0, 'ne': 45, 'e': 90, 'se': 135, 's': 180, 'sw': 225, 'w': 270, 'nw': 315}.get(str(direction).lower())
        if d is not None:
            w = np.array([math.sin(math.radians(d)), math.cos(math.radians(d))]); u = np.array([w[1], -w[0]])
            q = (np.concatenate(rings) - c); a, b = max(np.abs(q @ u).max(), .5), max(np.abs(q @ w).max(), .5)
    if rh is None or rh <= 0.05: rh = roof_height_default(sh, a, b)
    rh = float(min(rh, max(top - mh - 0.5, 0.3)))
    eave = zb + top - rh
    if sh in ('pyramidal', 'cone', 'dome', 'onion'):
        ext = rings[0]; cc = np.asarray(p.centroid.coords[0])
        if len(rings) > 1 or not _star(ext, cc):
            cc = np.asarray(p.representative_point().coords[0])
            if len(rings) > 1 or not _star(ext, cc):
                if sh in ('pyramidal', 'cone'): sh = 'hipped'
                else: return _merge([walls(rings, z_lo, [np.full(len(r), eave) for r in rings]), cap(p, eave)]), None
        if sh in ('pyramidal', 'cone', 'dome', 'onion'):
            wl = walls(rings, z_lo, [np.full(len(r), eave) for r in rings])
            k = len(ext)
            if sh in ('pyramidal', 'cone'):
                if sh == 'cone' and k < 12:
                    ang = np.linspace(0, 2 * math.pi, 25)[:-1]; rad = math.sqrt(p.area / math.pi)
                    ext2 = cc + np.column_stack([np.cos(ang), np.sin(ang)]) * rad; ring = ext2
                else: ring = ext
                V = np.vstack([np.column_stack([ring, np.full(len(ring), eave)]), [[cc[0], cc[1], eave + rh]]]); m = len(ring)
                j = np.arange(m); I = np.column_stack([j, (j + 1) % m, np.full(m, m)]).reshape(-1)
                if sh == 'cone' and k < 12: return _merge([wl, cap(p, eave)]), (V, I)
                return wl, (V, I)
            if sh == 'dome': prof = [(math.cos(t), math.sin(t)) for t in np.linspace(0, math.pi / 2, 9)[:-1]]
            else: prof = [(1.0, 0.0), (1.12, 0.12), (1.18, 0.26), (1.1, 0.42), (0.85, 0.58), (0.5, 0.74), (0.22, 0.88), (0.06, 0.97)]
            V = [np.column_stack([cc + (ext - cc) * s, np.full(k, eave + rh * f)]) for s, f in prof]
            V.append([[cc[0], cc[1], eave + rh]]); V = np.vstack(V); I = []
            j = np.arange(k); jn = (j + 1) % k
            for q in range(len(prof) - 1):
                A, B = q * k, (q + 1) * k
                I.append(np.column_stack([A + j, A + jn, B + j, A + jn, B + jn, B + j]).reshape(-1))
            A = (len(prof) - 1) * k; I.append(np.column_stack([A + j, A + jn, np.full(k, len(V) - 1)]).reshape(-1))
            return wl, (V, np.concatenate(I))
    P = planes(sh, a, b, rh)
    def zf(xy):
        q = np.asarray(xy) - c; du, dw = q @ u, q @ w
        return eave + np.clip(np.min([k0 + ku * du + kw * dw for k0, ku, kw in P], axis=0), 0, rh)
    # walls: insert the points where the lowest plane changes along each edge, so wall tops follow the roof exactly
    wr, wt = [], []
    for r in rings:
        out = []
        for i in range(len(r)):
            s, e = r[i], r[(i + 1) % len(r)]; out.append(s)
            qs, qe = s - c, e - c
            vs = np.array([k0 + ku * (qs @ u) + kw * (qs @ w) for k0, ku, kw in P]); ve = np.array([k0 + ku * (qe @ u) + kw * (qe @ w) for k0, ku, kw in P])
            ts = []
            for x in range(len(P)):
                for y in range(x + 1, len(P)):
                    d0, d1 = vs[x] - vs[y], ve[x] - ve[y]
                    if d0 * d1 < 0: ts.append(d0 / (d0 - d1))
            for t in sorted(ts):
                if 1e-3 < t < 1 - 1e-3: out.append(s + (e - s) * t)
        out = np.asarray(out); wr.append(out); wt.append(zf(out))
    wl = walls(wr, z_lo, wt)
    # roof facets: the footprint clipped to where each plane is the lowest
    big = 4 * (a + b) + 10; facets = []
    for i, (k0, ku, kw) in enumerate(P):
        reg = shapely.box(-big, -big, big, big)
        for j, (l0, lu, lw) in enumerate(P):
            if j == i: continue
            # plane_i <= plane_j  <=>  (ku-lu)*du + (kw-lw)*dw <= l0-k0
            A_, B_, C_ = ku - lu, kw - lw, l0 - k0; nrm = math.hypot(A_, B_)
            if nrm < 1e-9:
                if C_ < 0: reg = None; break
                continue
            # half plane as a large polygon in the (du, dw) frame
            n2 = np.array([A_, B_]) / nrm; d = C_ / nrm; t2 = np.array([-n2[1], n2[0]]); p0 = n2 * d
            hp = Polygon([p0 + t2 * 4 * big, p0 - t2 * 4 * big, p0 - t2 * 4 * big - n2 * 8 * big, p0 + t2 * 4 * big - n2 * 8 * big])
            reg = reg.intersection(hp)
            if reg.is_empty: reg = None; break
        if reg is None: continue
        rc = np.asarray(reg.exterior.coords)[:, :2]; xy = c + rc[:, :1] * u + rc[:, 1:] * w
        g = shapely.intersection(p, Polygon(xy).buffer(0))
        for q in shapely.get_parts(g):
            if q.geom_type != 'Polygon' or q.area < 0.01: continue
            v, t = _tri(_rings(q))
            if not len(t): continue
            qq = v - c; z = eave + np.clip(k0 + ku * (qq @ u) + kw * (qq @ w), 0, rh)
            facets.append((np.column_stack([v, z]), t.reshape(-1)))
    roof = _merge(facets)
    if roof is None: return _merge([walls(rings, z_lo, [np.full(len(r), zb + top) for r in rings]), cap(p, zb + top)]), None
    return wl, roof


# colours and materials --------------------------------------------------------------------------------------------
NAMED = {'white': '#f2f0ea', 'black': '#2a2a2a', 'grey': '#8c8c8c', 'gray': '#8c8c8c', 'silver': '#b8bcc0', 'red': '#9c3b2f', 'brown': '#7b5a44',
         'tan': '#d2b48c', 'beige': '#e6dcc3', 'gold': '#d9b23c', 'yellow': '#e2c64a', 'green': '#5d8f6c', 'blue': '#4b6fa8', 'lightgrey': '#c8c8c8',
         'lightgray': '#c8c8c8', 'darkgrey': '#5e5e5e', 'darkgray': '#5e5e5e', 'orange': '#d9822b', 'maroon': '#7a2e2e', 'cream': '#efe6cf',
         'darkred': '#7a2a22', 'darkgreen': '#3f6b4e', 'mediumaquamarine': '#66cdaa', 'sandybrown': '#d8a56d', 'ivory': '#f2efe2', 'pink': '#d9a3a3'}


def colour(v):
    if not v: return None
    s = str(v).strip().lower().split(';')[0]
    s = NAMED.get(s, s)
    if re.fullmatch(r'[0-9a-f]{6}', s): s = '#' + s
    m = re.fullmatch(r'#([0-9a-f]{6}|[0-9a-f]{3})', s)
    if not m: return None
    h = m.group(1)
    if len(h) == 3: h = ''.join(ch * 2 for ch in h)
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


# surface materials (style 10 + id in the building shader): no procedural windows, the colour is explicit
SURF = {'masonry': 0, 'copper': 1, 'gold': 2, 'glass': 3, 'glass_lit': 4, 'steel': 5, 'beacon': 6, 'glass_blue': 7, 'brick': 8, 'concrete': 9}
ROOF_MAT = {'copper': ('copper', '#6fa48c'), 'glass': ('glass', '#9cc0cf'), 'roof_tiles': ('masonry', '#9a5a45'), 'tile': ('masonry', '#9a5a45'),
            'slate': ('masonry', '#565a62'), 'metal': ('steel', '#7d8288'), 'steel': ('steel', '#9aa0a6'), 'zinc': ('steel', '#8d949a'),
            'tar_paper': ('masonry', '#6e6b67'), 'stone': ('masonry', '#b9ae98'), 'gold': ('gold', '#d9b23c'), 'brick': ('brick', '#9a5440'),
            'grass': ('masonry', '#6f8a55'), 'concrete': ('concrete', '#b8b5ae'), 'eternit': ('masonry', '#7a7a78'), 'plants': ('masonry', '#6f8a55')}
WALL_STYLE = {'brick': 'brick', 'sandstone': 'stone', 'stone': 'stone', 'limestone': 'stone', 'concrete': 'concrete', 'glass': 'glass',
              'metal': 'industrial', 'steel': 'industrial', 'plaster': 'civic', 'wood': 'wood', 'timber_framing': 'wood', 'mirror': 'glass'}


def roof_material(tags, sh):
    """(surface material id, (r, g, b)) for a roof from roof:colour / roof:material, or None for the style's own roof."""
    m = (tags.get('roof:material') or '').lower(); col = colour(tags.get('roof:colour'))
    if not m and not col: return None
    kind, hexc = ROOF_MAT.get(m, (None, None))
    if col is not None:
        r, g, b = col
        if kind is None:
            kind = 'gold' if (r > 190 and g > 150 and b < 110) else ('copper' if (g > r + 10 and g >= b - 10 and sh in ('dome', 'onion', 'cone', 'pyramidal')) else 'masonry')
        return SURF[kind], col
    if kind is None: return None   # an unknown roof:material with no colour: keep the style's own roof
    return SURF[kind], colour(hexc)


def wall_colour(tags):
    return colour(tags.get('building:colour'))


def rgb565(c):
    r, g, b = c; v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
    return v & 255, v >> 8


def cube(c):
    """A colour as one byte, 32 + a 6x6x6 cube index (the building shader overrides the wall colour with it)."""
    r, g, b = (min(5, int(round(x / 51))) for x in c)
    return 32 + r * 36 + g * 6 + b
