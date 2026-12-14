// Landmarks in 3D: detailed models of Berlin's iconic buildings (domes, towers, spires, pitched roofs), city-wide and
// from z10.5, so the skyline reads from far away and Gendarmenmarkt, Berliner Dom, Siegessäule… look like themselves
// close up. Data: web/src/assets/landmarks3d.bin.gz (built by tools/build-landmarks3d.ts from OSM building:parts,
// Berlin's LoD2 model and documented dimensions; format in shared/landmarks3d.ts), bundled as a hashed asset.
//
// Rendering: one small custom deck.gl layer per landmark (METER_OFFSETS around its origin), lit with the same
// MapLibre fill-extrusion formula and uniforms as the LoD2 pilot (buildings3d.ts), with per-vertex colours and
// materials: copper and gilded domes, sandstone, brick; floodlit stone, a glowing Reichstag dome, the blue glass of the
// new Gedächtniskirche and red aviation lights after dark. The base map's extrusions under each model are hidden
// (detailed buildings by feature id, the far skyline by its features' centres), and come back when the layer is off.
import { Layer, project32, COORDINATE_SYSTEM, type UpdateParameters, type DefaultProps } from '@deck.gl/core';
import { Model, Geometry } from '@luma.gl/engine';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta } from '../../core/types.ts';
import type { FocusId } from '../../core/focus.ts';
import { b3dModule, uniformsFor, setOsmHiddenSet, setLandmarksCover, type B3dProps } from './buildings3d.ts';
import { FAR_LAYER, FAR_SRC, farFeatures } from '../../map/far-buildings.ts';
import { decodeLandmarks, inOutline, type Landmarks3dHeader, type Landmark3dMesh } from '../../../../shared/landmarks3d.ts';
import assetUrl from '../../assets/landmarks3d.bin.gz?url';

const ID = 'landmarks3d';
/** Visible from here (the far skyline starts at 9.5). */
const MIN_ZOOM = 10.5;

const VS = /* glsl */ `\
#version 300 es
#define SHADER_NAME landmarks3d-vs
in vec4 positions;
in vec4 normals;
in vec4 colors;
out vec3 vNormal;
out vec3 vLocal;
out vec4 vCol;
out float vKind;
void main(void) {
  vec3 p = positions.xyz * b3d.u3.w;
  vLocal = p;
  vNormal = normals.xyz;
  vKind = floor(normals.w * 127.0 + 0.5);
  vCol = colors;
  vec4 common_position;
  gl_Position = project_position_to_clipspace(p, vec3(0.0), vec3(0.0), common_position);
}
`;

// materials: shared/landmarks3d.ts LM_MAT
const FS = /* glsl */ `\
#version 300 es
#define SHADER_NAME landmarks3d-fs
precision highp float;
in vec3 vNormal;
in vec3 vLocal;
in vec4 vCol;
in float vKind;
out vec4 fragColor;

void main(void) {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  bool wall = vKind < 0.5;
  float mat = floor(vCol.a * 255.0 + 0.5);
  vec3 m = vCol.rgb;
  float night = b3d.u1.w;
  float day = b3d.u5.w;
  bool gold = abs(mat - 2.0) < 0.5;
  bool glassy = abs(mat - 3.0) < 0.5 || abs(mat - 4.0) < 0.5 || abs(mat - 7.0) < 0.5;

  // after dark the materials follow the palette's night walls, keeping a hint of their hue (as the LoD2 pilot)
  vec3 base = mix(m, b3d.u2.xyz * (0.8 + 0.5 * m), (gold ? 0.55 : 0.85) * night);

  // MapLibre fill-extrusion lighting (see buildings3d.ts)
  vec3 col = base;
  float colorvalue = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col += 0.03;
  float directional = clamp(dot(n, b3d.u0.xyz), 0.0, 1.0);
  directional = mix(1.0 - b3d.u0.w, max(1.0 - colorvalue + b3d.u0.w, 1.0), directional);
  if (wall) directional *= mix(0.8, 1.0, smoothstep(0.0, 5.0, vLocal.z));
  vec3 lit = clamp(col * directional * b3d.u1.xyz, mix(vec3(0.0), vec3(0.3), 1.0 - b3d.u1.xyz), vec3(1.0));
  // metal sheen: gilding and copper catch the light on surfaces facing it
  float facing = clamp(dot(n, normalize(b3d.u0.xyz)), 0.0, 1.0);
  if (gold) lit += vec3(0.32, 0.24, 0.08) * pow(facing, 4.0) * day;
  if (abs(mat - 1.0) < 0.5) lit += vec3(0.05, 0.08, 0.06) * pow(facing, 3.0) * day;
  if (glassy) lit = mix(lit, lit * vec3(0.7, 0.8, 0.9) + vec3(0.03, 0.05, 0.08) * pow(1.0 - abs(n.z), 2.0), 0.6);

  // the blue glass-block walls of the new Gedächtniskirche: a concrete grid of ~2 m cells
  float cells = 1.0;
  if (abs(mat - 7.0) < 0.5 && wall) {
    vec2 t = normalize(vec2(-n.y, n.x) + 1e-5);
    vec2 g = fract(vec2(dot(vLocal.xy, t), vLocal.z) / 2.1);
    vec2 fw = fwidth(vec2(dot(vLocal.xy, t), vLocal.z) / 2.1);
    vec2 e = smoothstep(vec2(0.0), 0.12 + fw, g) * smoothstep(vec2(0.0), 0.12 + fw, 1.0 - g);
    cells = mix(0.35, 1.0, e.x * e.y);
    lit *= mix(0.75, 1.0, cells);
  }

  // night: floodlights on stone and brick (stronger low on the walls), glowing glass, gilding, beacons
  vec3 glow = vec3(0.0);
  if (mat < 0.5 || abs(mat - 8.0) < 0.5 || abs(mat - 9.0) < 0.5) {
    float flood = wall ? mix(0.3, 0.16, clamp(vLocal.z / 80.0, 0.0, 1.0)) : 0.08;
    glow = m * vec3(1.0, 0.82, 0.58) * flood;
  }
  else if (abs(mat - 1.0) < 0.5) glow = m * vec3(0.8, 1.0, 0.9) * 0.16;
  else if (gold) glow = vec3(1.0, 0.78, 0.36) * 0.42;
  else if (abs(mat - 4.0) < 0.5) glow = vec3(1.0, 0.86, 0.62) * 0.62;
  else if (abs(mat - 7.0) < 0.5) glow = vec3(0.1, 0.22, 0.8) * 0.6 * cells;
  else if (abs(mat - 5.0) < 0.5) glow = vec3(0.55, 0.6, 0.7) * 0.18;
  else if (abs(mat - 6.0) < 0.5) glow = vec3(1.0, 0.12, 0.06) * 1.1;
  fragColor = vec4(lit + glow * night, layer.opacity);
}
`;

interface LmLayerProps { mesh: Landmark3dMesh; uniforms: B3dProps }

class LandmarkLayer extends Layer<LmLayerProps> {
  static layerName = 'LandmarkLayer';
  static defaultProps: DefaultProps<LmLayerProps> = { mesh: { type: 'object', value: null as unknown as Landmark3dMesh, compare: false }, uniforms: { type: 'object', value: null as unknown as B3dProps, compare: false } };
  declare state: { model?: Model };

  getShaders() {
    return super.getShaders({ vs: VS, fs: FS, modules: [project32, b3dModule] });
  }

  initializeState() {}

  updateState(params: UpdateParameters<this>) {
    super.updateState(params);
    if (params.props.mesh !== params.oldProps.mesh) {
      this.state.model?.destroy();
      const m = params.props.mesh;
      this.setState({
        model: new Model(this.context.device, {
          ...this.getShaders(),
          id: this.props.id,
          geometry: new Geometry({
            topology: 'triangle-list',
            attributes: {
              positions: { value: m.pos, size: 4, normalized: true },
              normals: { value: m.nrm, size: 4, normalized: true },
              colors: { value: m.col, size: 4, normalized: true },
            },
            indices: m.idx,
          }),
        }),
      });
    }
  }

  draw() {
    const { model } = this.state;
    if (!model) return;
    model.shaderInputs.setProps({ b3d: this.props.uniforms as unknown as Record<string, unknown> });
    model.draw(this.context.renderPass);
  }

  finalizeState(context: Parameters<Layer['finalizeState']>[0]) {
    super.finalizeState(context);
    this.state.model?.destroy();
  }
}

// ------------------------------------------------------------------------------------------------ far skyline
type Filter = unknown[];
type Outline = Landmarks3dHeader['landmarks'][number]['outline'];

/** Ids of far-skyline features (GeoJSON, see map/far-buildings.ts) standing on a landmark: centre inside the
 *  outline, and not a much larger block that merely overlaps it. */
export function farIdsUnder(features: { id?: string | number; geometry?: { type: string; coordinates: unknown } }[], outlines: Outline[]): number[] {
  const boxes = outlines.map((o) => {
    const pts = o.flat();
    return { o, b: [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))] };
  });
  const ids: number[] = [];
  for (const f of features) {
    if (typeof f.id !== 'number' || f.geometry?.type !== 'Polygon') continue;
    const ring = (f.geometry.coordinates as number[][][])[0];
    if (!ring?.length) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sx = 0, sy = 0;
    for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); sx += x; sy += y; }
    const cx = sx / ring.length, cy = sy / ring.length;
    for (const { o, b } of boxes) {
      if (cx < b[0] || cx > b[2] || cy < b[1] || cy > b[3]) continue;
      const pad = 0.0004; // ~30 m
      if (x0 < b[0] - pad || x1 > b[2] + pad || y0 < b[1] - pad || y1 > b[3] + pad) continue;
      if (inOutline(o, cx, cy)) { ids.push(f.id); break; }
    }
  }
  return ids;
}

const FAR_TAG = 'lb-landmarks3d-far';
function setFarHidden(map: maplibregl.Map, ids: number[] | null) {
  if (!map.getLayer(FAR_LAYER)) return;
  // the same reversible wrapper as the detailed buildings (tagged with our own marker)
  const cur = map.getFilter(FAR_LAYER) as Filter | undefined;
  let base: Filter | null = cur ?? null;
  if (Array.isArray(cur) && cur[0] === 'all' && JSON.stringify(cur[cur.length - 1]) === JSON.stringify(['to-boolean', FAR_TAG])) base = cur[1] as Filter;
  const next = ids && ids.length ? ['all', base ?? true, ['!', ['match', ['id'], ids, true, false]], ['to-boolean', FAR_TAG]] : base;
  map.setFilter(FAR_LAYER, next as maplibregl.FilterSpecification | null);
}

/** The models' footprints while the layer is shown (for picking: main.ts keeps hidden tunnel trains from winning a
 *  tap on a landmark, since the custom layer itself is not pickable). */
let liveOutlines: Outline[] | null = null;
export function landmark3dAt(lon: number, lat: number): boolean {
  return !!liveOutlines && liveOutlines.some((o) => inOutline(o, lon, lat));
}

// ------------------------------------------------------------------------------------------------ controller
async function loadAsset(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  let b = new Uint8Array(await r.arrayBuffer());
  if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return decodeLandmarks(b);
}

export default function createLandmarks3dLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let header: Landmarks3dHeader | null = null;
  let meshes: Landmark3dMesh[] = [];
  let ghost = false;
  let error: string | null = null;
  let farIds: number[] | null = null;
  let farData: unknown = null;

  const active = () => !!(ctrl.visible && header);

  const syncFar = () => {
    if (!map || !header) return;
    // the far skyline's features from its own loader (no worker round trip); ids are computed once per dataset
    const fc = farFeatures() as { features?: { id?: number; geometry?: { type: string; coordinates: unknown } }[] } | null;
    if (!fc?.features?.length) return;
    if (fc !== farData) { farData = fc; farIds = farIdsUnder(fc.features, header.landmarks.map((l) => l.outline)); }
    setFarHidden(map, active() ? farIds : null);
  };

  const sync = () => {
    if (!map) return;
    setLandmarksCover(active());
    liveOutlines = active() ? header!.landmarks.map((l) => l.outline) : null;
    setOsmHiddenSet(map, ID, active() ? header!.landmarks.flatMap((l) => l.osmHide) : null);
    syncFar();
    map.triggerRepaint();
  };

  async function load() {
    try {
      const d = await loadAsset(assetUrl);
      header = d.header;
      meshes = d.meshes;
      error = null;
      sync();
    } catch (e) {
      error = String(e);
      console.warn('[landmarks3d]', e);
    }
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Landmarks in 3D',
    color: '#d9b23c',
    group: 'City',
    visible: true,
    start(m) {
      map = m;
      // the far skyline's data arrives later (after the first idle): hide its blocks under the models then
      m.on('sourcedata', (e: maplibregl.MapSourceDataEvent) => { if (e.sourceId === FAR_SRC && e.isSourceLoaded && header && farData !== farFeatures()) syncFar(); });
      void load();
    },
    onStyleLoad(m) { map = m; farData = null; sync(); },
    setVisible(v) { ctrl.visible = v; sync(); },
    setFocus(f: FocusId) { ghost = f !== 'all'; },
    meta(): LayerMeta {
      const n = header?.landmarks.length ?? 0;
      return {
        updated: header ? Date.parse(header.built) : null,
        stale: !!error,
        error,
        summary: header ? `${n} landmarks with real domes, towers and roofs` : error ? '3D landmarks unavailable' : 'Loading 3D landmarks…',
        stats: header ? { Landmarks: n, Triangles: header.landmarks.reduce((a, l) => a + l.triangles, 0).toLocaleString('en') } : undefined,
      };
    },
    deckLayers(nowMs) {
      if (!map || !ctrl.visible || !header || map.getZoom() < MIN_ZOOM) return [];
      const u = uniformsFor(map, nowMs, ghost, header.posScale);
      const uniforms: B3dProps = { ...u, u2: [u.u2[0], u.u2[1], u.u2[2], 1] };
      return header.landmarks.map((l, i) => new LandmarkLayer({
        id: `${ID}-${l.key}`,
        mesh: meshes[i],
        uniforms,
        coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS,
        coordinateOrigin: [l.origin[0], l.origin[1], 0],
        opacity: ghost ? 0.45 : 1,
        parameters: { depthWriteEnabled: true, depthCompare: 'less-equal', cullMode: 'none' },
      }));
    },
  };
  return ctrl;
}
