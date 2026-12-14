// Official 3D buildings (pilot, Mitte): Berlin's LoD2 city model with real roof shapes, replacing the OpenStreetMap
// extrusions inside the pilot area. Data: tools/build-buildings3d.ts (CityGML → per-km-tile meshes, static assets
// under /data/buildings3d/). The OSM extrusions the model replaces are hidden with a filter on the base map's
// building layers, and come back when this layer is switched off.
//
// Rendering: one small custom deck.gl layer per tile (METER_OFFSETS around the tile centre, quantised positions),
// lit exactly like MapLibre's fill-extrusions (same light direction/colour/intensity, read from map.getLight(), same
// formula and vertical gradient) so the model sits in the existing day/night look. Walls get procedural windows:
// dark panes by day, a mix of warm/cool lit rooms at night (offices light whole floors). Roofs: gravel grey (flat)
// or tile/slate (pitched).
import { Layer, project32, COORDINATE_SYSTEM, type UpdateParameters, type DefaultProps } from '@deck.gl/core';
import { Model, Geometry } from '@luma.gl/engine';
import type { ShaderModule } from '@luma.gl/shadertools';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta } from '../../core/types.ts';
import type { FocusId } from '../../core/focus.ts';
import { appliedTheme } from '../../map/berlinStyle.ts';
import { themeFor } from '../../map/style.ts';
import { hexRgb, mixRgb, clamp01, type RGB } from './_glow.ts';

const ID = 'buildings3d';
const BASE = '/data/buildings3d/';
/** Base-map layers the model replaces inside the pilot (the ground contact shadow stays). */
const OSM_LAYERS = ['building-3d', 'building-roof'];

export interface B3dIndex {
  version: number;
  built: string;
  source: string;
  bbox: [number, number, number, number];
  posScale: number;
  tiles: { id: string; file: string; origin: [number, number]; buildings: number; vertices: number; triangles: number; bytes: number }[];
  osmHide: number[];
}

export interface TileMesh { pos: Int16Array; nrm: Int8Array; attr: Uint8Array; idx: Uint32Array }

/** Split one decoded tile file (see tools/build-buildings3d.ts for the layout). */
export function decodeTile(buf: ArrayBuffer, vertices: number, triangles: number): TileMesh {
  const n = vertices;
  if (buf.byteLength !== n * 16 + triangles * 12) throw new Error(`buildings3d: tile size ${buf.byteLength} ≠ ${n * 16 + triangles * 12}`);
  return {
    pos: new Int16Array(buf, 0, n * 4),
    nrm: new Int8Array(buf, n * 8, n * 4),
    attr: new Uint8Array(buf, n * 12, n * 4),
    idx: new Uint32Array(buf, n * 16, triangles * 3),
  };
}

// ------------------------------------------------------------------------------------------------ shaders
/** Packed as vec4s (std140-safe): u0 light dir + intensity, u1 light colour + night, u2 wall low A + height scale,
 *  u3 wall low B + position scale, u4 wall mid A + ghost, u5 wall mid B + daylight, u6 wall tall A + night
 *  pattern mode (the OSM walls use the unlit windows pattern, see berlinStyle.ts), u7 wall tall B,
 *  u8 flat roof, u9 pitched roof. */
export type V4 = [number, number, number, number];
export interface B3dProps { u0: V4; u1: V4; u2: V4; u3: V4; u4: V4; u5: V4; u6: V4; u7: V4; u8: V4; u9: V4 }

const UNIFORM_BLOCK = /* glsl */ `\
uniform b3dUniforms {
  vec4 u0;
  vec4 u1;
  vec4 u2;
  vec4 u3;
  vec4 u4;
  vec4 u5;
  vec4 u6;
  vec4 u7;
  vec4 u8;
  vec4 u9;
} b3d;
`;

export const b3dModule = {
  name: 'b3d',
  vs: UNIFORM_BLOCK,
  fs: UNIFORM_BLOCK,
  uniformTypes: { u0: 'vec4<f32>', u1: 'vec4<f32>', u2: 'vec4<f32>', u3: 'vec4<f32>', u4: 'vec4<f32>', u5: 'vec4<f32>', u6: 'vec4<f32>', u7: 'vec4<f32>', u8: 'vec4<f32>', u9: 'vec4<f32>' },
} as const satisfies ShaderModule<B3dProps>;

const VS = /* glsl */ `\
#version 300 es
#define SHADER_NAME lod2-buildings-vs
in vec4 positions;
in vec4 normals;
in vec4 attrs;
out vec3 vNormal;
out vec3 vLocal;
out vec4 vAttr;
out float vKind;
void main(void) {
  vec3 p = positions.xyz * b3d.u3.w;
  p.z *= b3d.u2.w;
  vLocal = p;
  vNormal = normals.xyz;
  vKind = floor(normals.w * 127.0 + 0.5);
  vAttr = attrs;
  vec4 common_position;
  gl_Position = project_position_to_clipspace(p, vec3(0.0), vec3(0.0), common_position);
}
`;

const FS = /* glsl */ `\
#version 300 es
#define SHADER_NAME lod2-buildings-fs
precision highp float;
in vec3 vNormal;
in vec3 vLocal;
in vec4 vAttr;
in float vKind;
out vec4 fragColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// anti-aliased 1D box: 1 inside [a, b] of the unit cell
float box(float x, float a, float b, float w) {
  return smoothstep(a - w, a + w, x) - smoothstep(b - w, b + w, x);
}

void main(void) {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n; // two-sided: tolerate polygons stored inside-out
  float seed = vAttr.x;
  float height = vAttr.y * 255.0;
  bool pitched = vAttr.z > 0.5;
  bool wall = vKind < 0.5;
  float mat = floor(vAttr.w * 255.0 + 0.5); // 255: replaced by the "Landmarks in 3D" model (landmarks3d.ts)
  if (mat > 254.5 && b3d.u8.w > 0.5) discard;
  if (mat > 254.5) mat = 0.0;

  vec3 base;
  if (wall) {
    vec3 a = height < 22.0 ? b3d.u2.xyz : height < 60.0 ? b3d.u4.xyz : b3d.u6.xyz;
    vec3 b = height < 22.0 ? b3d.u3.xyz : height < 60.0 ? b3d.u5.xyz : b3d.u7.xyz;
    base = mix(a, b, fract(seed * 5.37));
    // night: the OSM walls show the lit-windows pattern, whose wall colours are near-black navy
    if (b3d.u6.w > 0.5) base = mix(vec3(0.106, 0.125, 0.188), vec3(0.133, 0.122, 0.153), step(0.7, fract(seed * 5.37)));
  } else if (vKind < 1.5) {
    base = b3d.u8.xyz * (0.93 + 0.1 * fract(seed * 3.1));
  } else {
    base = b3d.u9.xyz * (0.88 + 0.16 * fract(seed * 7.7));
  }
  vec3 landmarkGlow = vec3(0.0);
  if (mat > 0.5) {
    vec3 m = mat < 1.5 ? vec3(0.87, 0.81, 0.69)   // sandstone
      : mat < 2.5 ? vec3(0.40, 0.62, 0.53)        // copper (verdigris)
      : mat < 3.5 ? vec3(0.66, 0.33, 0.25)        // brick
      : mat < 4.5 ? vec3(0.88, 0.87, 0.84)        // concrete
      : mat < 5.5 ? vec3(0.66, 0.70, 0.75)        // steel
      : vec3(0.74, 0.84, 0.90);                   // glass
    // after dark, landmark materials follow the palette's night walls (keeping a hint of their hue)
    base = mix(m, b3d.u2.xyz * (0.8 + 0.5 * m), 0.92 * b3d.u1.w);
    // stone landmarks are floodlit after dark: a warm wash, stronger on the walls than on the roofs
    if (mat < 3.5) landmarkGlow = m * vec3(1.0, 0.8, 0.55) * (wall ? 0.22 : 0.08) * b3d.u1.w;
    if (mat > 5.5) landmarkGlow = vec3(1.0, 0.86, 0.62) * 0.55 * b3d.u1.w; // the Reichstag dome is lit at night
    if (mat > 4.5 && mat < 5.5) landmarkGlow = vec3(0.55, 0.6, 0.7) * 0.25 * b3d.u1.w;
  }

  // ---- windows (walls of real buildings only)
  float paneMask = 0.0;
  float near = 0.0; // 1 where individual windows resolve, 0 far away
  vec3 emissive = vec3(0.0);
  if (wall && mat < 0.5 && height > 4.5 && b3d.u4.w < 0.5) {
    vec2 t = normalize(vec2(-n.y, n.x) + 1e-5);
    float u = dot(vLocal.xy, t) + seed * 61.0;
    float v = vLocal.z / max(b3d.u2.w, 0.01);
    bool tower = height >= 60.0;
    float floorH = tower ? 3.7 : mix(3.0, 3.9, fract(seed * 7.31));
    float bay = tower ? 1.7 : mix(2.5, 3.5, fract(seed * 13.7));
    float ww = tower ? 0.86 : mix(0.42, 0.6, fract(seed * 3.9));
    float wh = tower ? 0.72 : mix(0.5, 0.62, fract(seed * 17.3));
    float ground = step(v, floorH);
    if (ground > 0.5) { ww = 0.78; wh = 0.66; }
    vec2 c = vec2(u / bay, v / floorH);
    vec2 cell = floor(c);
    vec2 f = fract(c);
    vec2 fw = fwidth(c);
    float aa = clamp(1.6 - 2.5 * max(fw.x, fw.y), 0.0, 1.0); // fade to average far away (no moiré)
    float m = box(f.x, 0.5 - ww * 0.5, 0.5 + ww * 0.5, fw.x) * box(f.y, 0.42 - wh * 0.5, 0.42 + wh * 0.5, fw.y);
    m *= step(0.6, v) * step(v, height - 0.4);
    paneMask = mix(ww * wh * 0.8, m, aa) * step(0.6, v);
    near = aa;
    // lit rooms at night: homes room by room, offices floor by floor
    float h = hash12(cell + vec2(seed * 97.0, seed * 13.0));
    float hf = hash12(vec2(cell.y, seed * 211.0));
    float share = tower ? 0.45 : mix(0.18, 0.42, fract(seed * 2.3));
    float lit = tower ? step(hf, share) * step(h, 0.9) : step(h, share);
    float warm = step(0.22, hash12(cell + 7.1));
    vec3 lc = warm > 0.5 ? mix(vec3(1.0, 0.72, 0.42), vec3(1.0, 0.84, 0.6), fract(h * 9.1)) : vec3(0.72, 0.84, 1.0);
    float k = mix(share * 0.75, lit * (0.6 + 0.4 * fract(h * 31.0)), aa);
    emissive = lc * k * paneMask * b3d.u1.w * 0.95;
  }

  // ---- MapLibre fill-extrusion lighting
  vec3 col = base;
  float colorvalue = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col += 0.03;
  float directional = clamp(dot(n, b3d.u0.xyz), 0.0, 1.0);
  directional = mix(1.0 - b3d.u0.w, max(1.0 - colorvalue + b3d.u0.w, 1.0), directional);
  if (wall) {
    float frac = clamp(vLocal.z / max(height * b3d.u2.w, 0.1), 0.0, 1.0);
    directional *= clamp(frac * pow(height / 150.0, 0.5), mix(0.7, 0.98, 1.0 - b3d.u0.w), 1.0);
    // contact darkening at the foot of the wall
    directional *= mix(0.78, 1.0, smoothstep(0.0, 4.0, vLocal.z));
  }
  vec3 lit3 = clamp(col * directional * b3d.u1.xyz, mix(vec3(0.0), vec3(0.3), 1.0 - b3d.u1.xyz), vec3(1.0));
  // MapLibre's pattern shader draws the night walls unlit: do the same (a faint shade keeps the forms readable)
  if (wall && b3d.u6.w > 0.5) lit3 = base * mix(0.85, 1.08, clamp(dot(n, normalize(b3d.u0.xyz)), 0.0, 1.0));
  // panes: darker, slightly cool glass by day; near-black glass at night (the emissive light goes on top)
  vec3 glass = mix(lit3 * vec3(0.56, 0.6, 0.66) + vec3(0.02, 0.03, 0.05), lit3 * 0.35, b3d.u1.w);
  // by day the panes read close up and fade out with distance, so far walls keep the palette's plaster colour
  lit3 = mix(lit3, glass, paneMask * mix(mix(0.06, 0.38, near), 1.0, b3d.u1.w));
  fragColor = vec4(lit3 + emissive + landmarkGlow, layer.opacity);
}
`;

interface LoD2LayerProps { mesh: TileMesh; uniforms: B3dProps }

class LoD2Layer extends Layer<LoD2LayerProps> {
  static layerName = 'LoD2Layer';
  static defaultProps: DefaultProps<LoD2LayerProps> = { mesh: { type: 'object', value: null as unknown as TileMesh, compare: false }, uniforms: { type: 'object', value: null as unknown as B3dProps, compare: false } };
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
              attrs: { value: m.attr, size: 4, normalized: true },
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

// ------------------------------------------------------------------------------------------------ light + colours
function parseColor(s: unknown): RGB {
  if (typeof s !== 'string') return [255, 255, 255];
  if (s.startsWith('#')) return hexRgb(s);
  const m = /rgba?\(([^)]+)\)/.exec(s);
  if (m) { const v = m[1].split(',').map((x) => parseFloat(x)); return [v[0], v[1], v[2]]; }
  return [255, 255, 255];
}
const unit = (c: RGB): RGB => [c[0] / 255, c[1] / 255, c[2] / 255];

/** MapLibre's light (map anchor) as an east/north/up vector toward the light, scaled like fill-extrusion's u_lightpos
 *  (|v| = r). Matches what MapLibre renders: walls facing the given azimuth are the lit ones. */
export function lightDirENU(position: [number, number, number]): [number, number, number] {
  const [r, az, polar] = position;
  const a = (az * Math.PI) / 180, p = (polar * Math.PI) / 180;
  return [r * Math.sin(a) * Math.sin(p), r * Math.cos(a) * Math.sin(p), r * Math.cos(p)];
}

const ROOF_TILE = hexRgb('#a86a55'), ROOF_SLATE = hexRgb('#787b83'), ROOF_FLAT = hexRgb('#c9c5bd');

/** Set by the landmarks layer while it draws its models: the pilot then drops its LoD2 copies of them. */
let landmarksCover = false;
export function setLandmarksCover(on: boolean) { landmarksCover = on; }

export function uniformsFor(map: maplibregl.Map, nowMs: number, ghost: boolean, posScale: number): B3dProps {
  const theme = appliedTheme(map) ?? themeFor(new Date(nowMs));
  const p = theme.palette;
  const light = map.getLight?.() as { position?: [number, number, number]; color?: string; intensity?: number } | undefined;
  const pos = Array.isArray(light?.position) ? light!.position : [1.5, 210, 30] as [number, number, number];
  const night = clamp01((p.windows - 0.3) / 0.5);
  const day = theme.daylight;
  // roofs: real materials by day, the palette's night roof after dark
  const roofP = mixRgb(mixRgb(ROOF_TILE, ROOF_SLATE, 0.35), hexRgb(p.roof), 1 - day);
  // flat roofs: gravel grey warmed toward the palette's plaster, so they sit with the OSM roofs around the pilot
  const roofF = mixRgb(mixRgb(ROOF_FLAT, hexRgb(p.bLow[0]), 0.45), hexRgb(p.roof), 1 - day);
  const z = map.getZoom();
  const v4 = (c: number[], w = 0): V4 => [c[0], c[1], c[2], w];
  return {
    u0: v4(lightDirENU(pos), light?.intensity ?? p.lightIntensity),
    u1: v4(unit(parseColor(light?.color ?? p.lightColor)), ghost ? 0 : night),
    u2: v4(unit(hexRgb(p.bLow[0])), clamp01((z - 13) / 0.4)),
    u3: v4(unit(hexRgb(p.bLow[2])), 32767 / posScale),
    u4: v4(unit(hexRgb(p.bMid[0])), ghost ? 1 : 0),
    u5: v4(unit(hexRgb(p.bMid[1])), day),
    u6: v4(unit(hexRgb(p.bTall[0])), p.windows > 0.5 ? 1 : 0),
    u7: v4(unit(hexRgb(p.bTall[3]))),
    u8: v4(unit(roofF), landmarksCover ? 1 : 0),
    u9: v4(unit(roofP)),
  };
}

// ------------------------------------------------------------------------------------------------ OSM hide filter
type Filter = unknown[];
const TAG = 'lb-buildings3d-pilot';

/** Wrap / unwrap a base-map building filter with "not one of the pilot's OSM features". */
export function withPilotHidden(cur: Filter | undefined | null, ids: number[] | null): Filter | null {
  // unwrap ours: ['all', base, ['!', ['match', ['id'], [...], true, false]], ['to-boolean', TAG]]
  let base: Filter | null = cur ?? null;
  if (Array.isArray(cur) && cur[0] === 'all' && JSON.stringify(cur[cur.length - 1]) === JSON.stringify(['to-boolean', TAG])) base = cur[1] as Filter;
  if (!ids || !ids.length) return base;
  const notPilot = ['!', ['match', ['id'], ids, true, false]];
  return ['all', base ?? true, notPilot, ['to-boolean', TAG]];
}

/** Base-map features hidden by each 3D model (the pilot, the landmarks), combined into one filter. */
const hiddenSets = new Map<string, number[]>();

export function setOsmHiddenSet(map: maplibregl.Map, key: string, ids: number[] | null) {
  if (ids && ids.length) hiddenSets.set(key, ids);
  else hiddenSets.delete(key);
  const all = [...new Set([...hiddenSets.values()].flat())].sort((a, b) => a - b);
  for (const id of OSM_LAYERS) {
    if (!map.getLayer(id)) continue;
    const next = withPilotHidden(map.getFilter(id) as Filter | undefined, all.length ? all : null);
    map.setFilter(id, next as maplibregl.FilterSpecification | null);
  }
}

// ------------------------------------------------------------------------------------------------ controller
async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  let buf = await r.arrayBuffer();
  const b = new Uint8Array(buf, 0, 2);
  // gzip on disk; some hosts already decode it on the way (Content-Encoding)
  if (b[0] === 0x1f && b[1] === 0x8b) buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return buf;
}

export default function createBuildings3dLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let index: B3dIndex | null = null;
  let tiles: { id: string; origin: [number, number, number]; mesh: TileMesh }[] = [];
  let ghost = false;
  let error: string | null = null;
  let loading = false;

  const totals = () => (index ? {
    buildings: index.tiles.reduce((a, t) => a + t.buildings, 0),
    triangles: index.tiles.reduce((a, t) => a + t.triangles, 0),
    mb: index.tiles.reduce((a, t) => a + t.bytes, 0) / 1e6,
  } : null);

  const syncOsm = () => { if (map) setOsmHiddenSet(map, 'pilot', ctrl.visible && tiles.length && index ? index.osmHide : null); };

  async function load() {
    if (loading || index) return;
    loading = true;
    try {
      const res = await fetch(`${BASE}index.json`, { cache: 'no-cache' });
      const ct = res.headers.get('content-type') ?? '';
      if (!res.ok || ct.includes('text/html')) throw new Error(`3D model not built on this host (npm run build-buildings3d): HTTP ${res.status} ${ct}`);
      const idx = (await res.json()) as B3dIndex;
      const v = encodeURIComponent(idx.built);
      const loaded = await Promise.all(idx.tiles.map(async (t) => ({
        id: t.id,
        origin: [t.origin[0], t.origin[1], 0] as [number, number, number],
        mesh: decodeTile(await fetchBytes(`${BASE}${t.file}?v=${v}`), t.vertices, t.triangles),
      })));
      index = idx;
      tiles = loaded;
      error = null;
      syncOsm();
      map?.triggerRepaint();
    } catch (e) {
      error = String(e);
      console.warn('[buildings3d]', e);
    } finally {
      loading = false;
    }
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Official 3D buildings',
    color: '#c98b6b',
    group: 'City',
    visible: true,
    start(m) {
      map = m;
      // off the critical path: the model is small (~2.5 MB) but the app should be interactive first
      setTimeout(() => { void load(); }, 1200);
    },
    onStyleLoad(m) { map = m; syncOsm(); },
    setVisible(v) { ctrl.visible = v; syncOsm(); },
    setFocus(f: FocusId) { ghost = f !== 'all'; },
    meta(): LayerMeta {
      const t = totals();
      return {
        updated: index ? Date.parse(index.built) : null,
        stale: !!error && !index && !/not built/.test(error),
        error,
        summary: t ? `Mitte pilot · ${t.buildings.toLocaleString('en')} buildings with real roofs (LoD2)` : error ? (/not built/.test(error) ? 'Not built on this server: OSM extrusions shown' : '3D model unavailable') : 'Loading the official 3D model…',
        stats: t ? { Buildings: t.buildings, Triangles: t.triangles.toLocaleString('en'), Download: `${t.mb.toFixed(1)} MB` } : undefined,
      };
    },
    deckLayers(nowMs) {
      if (!map || !ctrl.visible || !tiles.length || map.getZoom() < 13) return [];
      const uniforms = uniformsFor(map, nowMs, ghost, index!.posScale);
      return tiles.map((t) => new LoD2Layer({
        id: `${ID}-${t.id}`,
        mesh: t.mesh,
        uniforms,
        coordinateSystem: COORDINATE_SYSTEM.METER_OFFSETS,
        coordinateOrigin: t.origin,
        opacity: ghost ? 0.45 : 1,
        parameters: { depthWriteEnabled: true, depthCompare: 'less-equal', cullMode: 'none' },
      }));
    },
  };
  return ctrl;
}
