// The transit map in the engine, as the classic MapLibre app drew it (web/src/layers/transit.ts, feeds/stations.ts,
// map/focus.ts): every U-Bahn, S-Bahn, tram and bus route as a clear line in its official VBB/BVG colour, U-Bahn
// tunnels dashed on the surface (and at their real depth in the x-ray view), line badges along the lines, U- and
// S-Bahn stations with their U/S signs and names, a glow halo around every vehicle, focus views that light one mode
// and dim and desaturate the rest of the city, and the selected vehicle's line with its upcoming stops.
//
// Geometry: the bake's GTFS shapes (/city/shapes.json: rail with height and an underground flag per point, buses on
// the ground). Colours: the transit worker's route list, the same the vehicles use (feed.ts), so lines and trains match.
// It replaces the Fleet's own quiet route ribbons (fleet.lines, hidden) and the World's station medallions (the
// 'stations' layer's glyph distance is set to 0; the station entities, their cards and departures stay as they were).
//
// One instance, made by BerlinCity (../city/index.ts). The HUD drives it through window.lb.transitMap or by importing
// `transitMap` from here: setFocus, setColorBy, selectVehicle, frameVehicleAndStop (see the API at the bottom).
import * as THREE from 'three';
import { toX, toZ } from '../../../../shared/geo.ts';
import { U } from '../../engine/env.ts';
import type { Engine } from '../../engine/engine.ts';
import type { Fleet, Track } from '../../live/fleet.ts';
import { layer } from '../../live/layers.ts';
import type { Live } from '../../live/store.ts';
import type { World } from '../../live/world.ts';
import type { App } from '../../ui/app.ts';
import type { Labels } from '../../ui/labels.ts';
import { cityFetch } from '../city-files.ts';
import { transitApi } from '../../../../../web/src/transit/client.ts';
import { MODE_BIT, stationName } from '../../../../../shared/transit-search.ts';
import type { Mode, TripDetail } from '../../../../../shared/transit.ts';
import { transit } from './feed.ts';
import { bakedMode, inkOn, lineKey, netColor, vividHex } from './colors.ts';
import { FOCUS_VIEWS, MODE_ORDER, dimmed, focus, focusMask, modeInFocus, type ColorBy, type FocusId } from './focus.ts';
import { badgeCandidates, declutter, dedupePolylines, ribbon, type Badge, type Poly, type ScreenItem } from './netgeom.ts';

/** Core width per mode: [pixels, metres]. Lines are `pixels` wide on screen, never narrower than `metres` close up. */
const WIDTH: Record<Mode, [number, number]> = { ubahn: [3.4, 4.5], sbahn: [3.2, 4.5], rail: [2.4, 3.5], tram: [2.2, 2.6], bus: [1.5, 2], ferry: [2, 3] };
/** Ribbon half-width as a multiple of the core's: the glow lives in the rest. */
const GLOW = 3.4;
const U_BLUE = '#115D91', S_GREEN = '#008D4F';
/** The layer switch each mode follows (live/layers.ts). */
const LAYER_OF: Record<Mode, string> = { ubahn: 'rail', tram: 'rail', sbahn: 'commuter', rail: 'commuter', bus: 'bus', ferry: 'sea' };
/** City layers switched off (not saved) while a focus view is on. */
const QUIET = ['wall', 'wallpieces', 'markets'];
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

interface LineGroup { key: string; name: string; mode: Mode; color: string; polys: Poly[]; idx: number }

const VERT = /* glsl */ `
attribute vec3 aNrm; attribute float aS; attribute vec3 aCol; attribute vec4 aInfo; attribute vec2 aW; attribute float aY2;
uniform float uPxK,uMpp,uSel,uFocusOn,uXray,uGlowK; uniform vec3 uLitA,uLitB,uShowA,uShowB;
varying vec3 vC; varying float vSide,vS,vTun,vLit,vSelK,vA,vBus;
float pick(vec3 a, vec3 b, int m){ return m==0?a.x:m==1?a.y:m==2?a.z:m==3?b.x:m==4?b.y:b.z; }
void main(){
  int m=int(aInfo.x+.5); float tun=aInfo.y;
  float show=pick(uShowA,uShowB,m); float lit=mix(1.,pick(uLitA,uLitB,m),uFocusOn);
  float sel=uSel<-.5?-1.:(abs(aInfo.z-uSel)<.5?1.:0.);
  vec3 p=position; if(tun>.5) p.y=mix(p.y,aY2,uXray);
  vec4 mv=modelViewMatrix*vec4(p,1.); float mppV=max(1.,-mv.z)*uPxK;
  float px=aW.x*(sel>.5?1.9:1.)*(1.+.8*uFocusOn*lit);
  float core=.5*clamp(aW.y,px*mppV,px*2.2*mppV);
  float hw=core*uGlowK;
  p.xz+=aNrm.xy*hw*aNrm.z*show;
  gl_Position=projectionMatrix*viewMatrix*vec4(p,1.); gl_Position.z-=.0006*gl_Position.w;
  vC=aCol; vSide=aNrm.z*uGlowK; vS=aS; vTun=tun; vLit=lit; vSelK=sel; vA=show; vBus=m==3?1.:0.;
}`;
const FRAG = /* glsl */ `
precision highp float;
uniform float uLamps,uNight,uXray,uMpp,uFocusOn,uFade,uDay;
varying vec3 vC; varying float vSide,vS,vTun,vLit,vSelK,vA,vBus;
void main(){
  if(vA<.01) discard;
  float d=abs(vSide), aa=max(fwidth(vSide),1e-3)*1.2;
  float core=1.-smoothstep(1.-aa,1.+aa,d);
  // the glow: soft, stronger at night (and the core turns emissive, so the bloom picks it up)
  float glow=exp(-d*d*.42)*(.07+.30*uLamps);
  vec3 col=vC;
  if(vTun>.5){
    // underground: a soft tube with a dashed bright core, solid in the x-ray view
    float dash=step(.42,fract(vS/max(14.,uMpp*11.)));
    float inner=1.-smoothstep(.38-aa,.38+aa,d);
    core*=mix(mix(.42,.8,uFocusOn*vLit),1.,max(dash*inner,uXray));
    col=mix(col,vec3(1.),.35*inner*dash);
    glow*=.8;
  }
  float lit=vLit;
  // the bus network is dense: quieter, no glow, unless it is the bus view
  float bq=mix(1.,mix(.55,1.,uFocusOn*lit),vBus); core*=bq; glow*=mix(1.,.25+.75*uFocusOn*lit,vBus);
  if(vSelK>-.5){ lit*=mix(.22,1.,vSelK); glow*=vSelK>.5?2.2:.3; if(vSelK>.5) col=mix(col,vec3(1.),.18*core); }
  // dimmed: grey, faint, no glow
  float g=dot(col,vec3(.3,.59,.11)); col=mix(vec3(g)*.8,col,lit*.9+.1);
  glow*=lit;
  float a=core*mix(.14,.95+.05*uFocusOn,lit)+glow*(1.+uFocusOn*lit)*(1.-core);
  vec3 em=col*(uDay+uLamps*1.4);
  gl_FragColor=vec4(em,a*vA*uFade);
}`;

/** Full-screen veil drawn over the city before the vehicles (opaque queue, custom blending): the focus view's dim. */
function veil(): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { ...U, uK: { value: 0 } }, depthTest: false, depthWrite: false, transparent: false,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
    vertexShader: 'void main(){ gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: /* glsl */ `precision highp float; uniform float uK,uNight,uLamps; void main(){
      vec3 night=vec3(.010,.014,.024), day=vec3(.42,.44,.47);
      gl_FragColor=vec4(mix(day,night,max(uNight,uLamps*.8)),uK); }`,
  }));
  m.frustumCulled = false; m.renderOrder = 9; m.visible = false; m.matrixAutoUpdate = false;
  return m;
}

/** A crisp marker for every transit vehicle (the selected one a little bigger and brighter). */
function halos(cap: number) {
  const g = new THREE.BufferGeometry();
  for (const [k, n] of [['position', 3], ['col', 4]] as const) { const a = new THREE.BufferAttribute(new Float32Array(cap * n), n); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(k, a); }
  const p = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: true, blending: THREE.NormalBlending, uniforms: { ...U, uSize: { value: 1 }, uCore: { value: 0 } },
    vertexShader: 'attribute vec4 col; uniform float uSize; varying vec4 vC; varying float vInv; varying float vPh; void main(){ vPh=position.x*.013+position.z*.011; vInv=step(3.5,col.a); float a=col.a-4.*vInv; vC=vec4(col.rgb,a); vec4 mv=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*mv; gl_Position.z-=.004*gl_Position.w; gl_PointSize=a>1.5?uSize*1.35:uSize*(a>.75?1.:.8); }',
    // a crisp marker: a disc in the line colour with a white rim and only a faint glow around it (the old soft blobs
    // read as blurry); close up, where the 3D trains are big enough, it fades to a faint glow under the model
    fragmentShader: /* glsl */ `precision highp float; uniform float uLamps,uTime,uCore; varying vec4 vC; varying float vInv; varying float vPh; void main(){
      vec2 q=gl_PointCoord*2.-1.; float d=length(q); if(d>1.) discard;
      bool sel=vC.a>1.5; float k=sel?1.:vC.a, aa=fwidth(d)*1.3, R=sel?.5:.44;
      float dot=1.-smoothstep(R-aa,R+aa,d), rim=1.-smoothstep(R+.14-aa,R+.14+aa,d);
      // a slow pulse: the vehicles are live, they shine a little against the still lines
      float glow=exp(-d*d*5.)*(.3+.35*uLamps)*(sel?1.6:1.)*(.8+.35*sin(uTime*3.+vPh));
      vec3 col=vC.rgb*(1.02+uLamps*.55);
      // vInv (rail, tram, ferry): a white centre in a ring of the line colour with a thin dark edge, so the train stands
      // out on its own line; buses keep the red disc with a white rim
      float core=1.-smoothstep(R*.62-aa,R*.62+aa,d), edge=1.-smoothstep(R+.22-aa,R+.22+aa,d);
      vec3 cb=mix(mix(col,vec3(1.),rim*(1.-dot)*uCore),col,dot*uCore);
      vec3 ci=mix(vec3(.08),mix(col,vec3(1.),core),rim);
      vec3 c=mix(cb,mix(cb,ci,uCore),vInv);
      float a=max(mix(rim,edge,vInv)*uCore*(sel?1.:.96),glow);
      c=mix(c,vec3(1.),glow*vInv*(1.-rim)*.8);
      gl_FragColor=vec4(c,min(1.,a)*k); }`,
  }));
  p.frustumCulled = false; p.renderOrder = 47; p.matrixAutoUpdate = false;
  return p;
}

const BUS_DOT = new THREE.Color('#ff3b30');
/** The user's own "plain buildings" setting (main.ts keeps it in localStorage as lb.plain). */
const plainPref = () => { try { return JSON.parse(localStorage.getItem('lb.plain') ?? 'false') ? 1 : 0; } catch { return 0; } };

const CSS = /* css */ `
.tmap{position:absolute;inset:0;pointer-events:none;overflow:hidden;font:800 11.5px/1 Inter,system-ui,-apple-system,sans-serif}
.tmap>*{position:absolute;left:0;top:0;will-change:transform;transition:opacity .35s;opacity:0;white-space:nowrap}
.tmap>.in{opacity:1}
.tm-b{padding:3px 5px 2px;border-radius:9px;letter-spacing:.01em;box-shadow:0 1px 3px rgba(0,0,0,.35);font-size:11px}
.tm-b.r{border-radius:3px;font-size:12px;padding:3px 5px}
.tm-s{display:flex;align-items:center;gap:5px;pointer-events:auto;cursor:pointer;padding:2px}
.tm-s i{display:inline-grid;place-items:center;width:15px;height:15px;color:#fff;font:800 11px/1 Inter,system-ui,sans-serif;font-style:normal;border:1.5px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.45)}
.tm-s i.u{background:${U_BLUE};border-radius:3px}.tm-s i.s{background:${S_GREEN};border-radius:50%}.tm-s i.r{background:#C8102E;border-radius:3px;font-size:9px}
.tm-s i.t{width:8px;height:8px;border-radius:50%;background:#BE1414;border-width:1.5px}.tm-s i.f{background:#0A8FB0;border-radius:50%;font-size:9px}
.tm-s span{color:#1d2129;font:700 11.5px/1 Inter,system-ui,sans-serif;text-shadow:0 0 3px #fff,0 0 3px #fff,0 0 2px #fff}
.night .tm-s span,.tmap.dark .tm-s span{color:#eef1f6;text-shadow:0 0 3px #05070c,0 0 3px #05070c,0 0 2px #05070c}
.tm-s.sm i{width:11px;height:11px;font-size:8.5px;border-width:1px}.tm-s.sm i.t{width:7px;height:7px}
.tm-s.on i{transform:scale(1.35)}.tm-s.on span{font-weight:800}
.tm-s.dim{opacity:.35}
.tm-n{display:flex;align-items:center;gap:5px;pointer-events:auto;cursor:pointer}
.tm-n b{width:11px;height:11px;border-radius:50%;background:#fff;border:3px solid var(--c);box-shadow:0 0 0 1.5px rgba(0,0,0,.35)}
.tm-n span{font:700 11px/1.15 Inter,system-ui,sans-serif;color:#fff;background:rgba(14,17,24,.82);padding:3px 6px;border-radius:6px;border-left:3px solid var(--c)}
.tm-n em{font-style:normal;opacity:.75;font-weight:600;margin-left:4px}
.tm-n.target b{animation:tmpulse 1.2s infinite}
@keyframes tmpulse{0%{box-shadow:0 0 0 0 var(--c)}100%{box-shadow:0 0 0 14px transparent}}
`;

type Pool = Map<string, HTMLElement>;

export class TransitMap {
  readonly group = new THREE.Group();
  private groups: LineGroup[] = []; private byKey = new Map<string, LineGroup>();
  private rail: THREE.Mesh | null = null; private bus: THREE.Mesh | null = null; private colorsFromWorker = false;
  private mats: THREE.ShaderMaterial[] = [];
  private uni = {
    uPxK: { value: 0.001 }, uMpp: { value: 1 }, uSel: { value: -1 }, uFocusOn: { value: 0 }, uGlowK: { value: GLOW }, uFade: { value: 1 }, uDay: { value: 1.25 },
    uLitA: { value: new THREE.Vector3(1, 1, 1) }, uLitB: { value: new THREE.Vector3(1, 1, 1) }, uShowA: { value: new THREE.Vector3(1, 1, 1) }, uShowB: { value: new THREE.Vector3(1, 1, 1) },
  };
  private veil = veil(); private halo = halos(4000); private veilK = 0; private plainOn = false;
  private el: HTMLDivElement; private badges: Badge[] = []; private placed: { badges: Badge[]; stations: StationMark[]; stops: StopMark[] } = { badges: [], stations: [], stops: [] };
  private pool: Pool = new Map(); private placedAt = 0; private lastCam = ''; private stationsSeq = -1; private stations: StationMark[] = [];
  private trip: { id: string; at: number; d: TripDetail | null; busy: boolean } | null = null; private target: { stopId: number; until: number } | null = null;
  private saved: { worldVisible: boolean; bikesOn: boolean; bikesFar: number; xray: number; quiet: Record<string, boolean> } | null = null;
  private loaded = false;

  constructor(private en: Engine, private live: Live, private fleet: Fleet, private world: World, private app: App, private labels: Labels) {
    this.group.matrixAutoUpdate = false; en.scene.add(this.group); this.group.add(this.halo); en.scene.add(this.veil);
    const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
    this.el = document.createElement('div'); this.el.className = 'tmap'; this.el.setAttribute('aria-label', 'Transit lines and stations');
    document.body.insertBefore(this.el, labels.el.nextSibling ?? document.getElementById('ui'));
    // the World's round station medallions give way to the U/S signs drawn here (cards and departures are unchanged)
    layer('stations').far = 0;
    this.fleet.dim = (t: Track) => dimmed(t.e, focus.get());
    focus.on((f) => this.applyFocus(f));
    focus.onColorBy((c) => this.applyColorBy(c));
    this.halo.onBeforeRender = () => this.updateHalos();
    en.onFrame.push((dt) => this.update(dt));
    void this.load();
  }

  // ---------------------------------------------------------------- lines
  private async load() {
    try {
      const d = await (await cityFetch('/city/shapes.json?v=' + this.en.city.version)).json();
      const groups = new Map<string, LineGroup>();
      const add = (name: string, mode: Mode, poly: Poly) => { const k = lineKey(mode, name); let g = groups.get(k); if (!g) groups.set(k, (g = { key: k, name, mode, color: netColor(name, mode), polys: [], idx: groups.size })); g.polys.push(poly); };
      const h = (x: number, z: number) => Math.max(0, this.en.city.height(x, z));
      for (const r of Object.values<any>(d.rail ?? {})) {
        const mode = bakedMode(r.type, r.name);
        for (const l of r.lines as number[][]) {
          const n = l.length / 4, xz = new Float32Array(n * 2), y = new Float32Array(n), y2 = new Float32Array(n), under = new Uint8Array(n);
          for (let i = 0; i < n; i++) { const x = l[i * 4], z = l[i * 4 + 1], g = h(x, z), u = l[i * 4 + 3] === 1; xz[i * 2] = x; xz[i * 2 + 1] = z; under[i] = u ? 1 : 0; y[i] = u ? g + 0.5 : Math.max(l[i * 4 + 2], g) + 0.45; y2[i] = l[i * 4 + 2] + 1.2; }
          add(r.name, mode, Object.assign({ xz, y, under }, { y2 }));
        }
      }
      for (const [name, ls] of Object.entries<any>(d.bus ?? {})) for (const l of ls as number[][]) {
        const n = (l.length - 1) / 3, xz = new Float32Array(n * 2), y = new Float32Array(n), under = new Uint8Array(n);
        for (let i = 0; i < n; i++) { const x = l[1 + i * 3], z = l[2 + i * 3]; xz[i * 2] = x; xz[i * 2 + 1] = z; y[i] = h(x, z) + 0.35; }
        add(name, 'bus', Object.assign({ xz, y, under }, { y2: y }));
      }
      this.groups = [...groups.values()];
      for (const g of this.groups) { g.polys = dedupePolylines(g.polys); this.byKey.set(g.key, g); }
      this.recolor();
      this.rail = this.mesh(this.groups.filter((g) => g.mode !== 'bus'), 9.6);
      this.bus = this.mesh(this.groups.filter((g) => g.mode === 'bus'), 9.3);
      this.makeBadges();
      this.loaded = true;
      this.applyFocus(focus.get());
    } catch (e) { console.warn('[transit-map] lines', e); }
  }

  /** Line colours from the worker's route list (as the vehicles have them), else the official table. */
  private recolor() {
    const R = transit.routeList; if (R) { const c = new Map(R.map((r) => [r.line, r.color])); for (const g of this.groups) g.color = c.get(g.key) ?? netColor(g.name, g.mode); this.colorsFromWorker = true; }
    for (const m of [this.rail, this.bus]) if (m) { const a = m.geometry.getAttribute('aCol') as THREE.BufferAttribute, gi = m.userData.groupOf as Uint32Array; const c = new THREE.Color(); for (let v = 0; v < gi.length; v++) { c.set(vividHex(this.groups[gi[v]].color)); a.setXYZ(v, c.r, c.g, c.b); } a.needsUpdate = true; }
    if (this.badges.length) this.makeBadges();
  }

  private mesh(groups: LineGroup[], order: number): THREE.Mesh {
    const polys: Poly[] = [], gOf: number[] = [];
    for (const g of groups) for (const p of g.polys) { polys.push(p); gOf.push(g.idx); }
    const r = ribbon(polys), nv = r.s.length;
    let start = 0; const col = new Float32Array(nv * 3), info = new Float32Array(nv * 4), w = new Float32Array(nv * 2), y2 = new Float32Array(nv), groupOf = new Uint32Array(nv), c = new THREE.Color();
    for (let v = 0; v < nv; v++) {
      const pi = r.poly[v], g = this.groups[gOf[pi]], p = polys[pi] as Poly & { y2: Float32Array }, i = (v - (v === 0 || r.poly[v - 1] !== pi ? (start = v) : start)) >> 1;
      c.set(vividHex(g.color)); col.set([c.r, c.g, c.b], v * 3);
      info.set([MODE_ORDER.indexOf(g.mode), r.under[v], g.idx, 0], v * 4); w.set(WIDTH[g.mode], v * 2); y2[v] = p.y2[i] ?? r.pos[v * 3 + 1]; groupOf[v] = g.idx;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(r.pos, 3)); geo.setAttribute('aNrm', new THREE.BufferAttribute(r.nrm, 3)); geo.setAttribute('aS', new THREE.BufferAttribute(r.s, 1));
    geo.setAttribute('aCol', new THREE.BufferAttribute(col, 3)); geo.setAttribute('aInfo', new THREE.BufferAttribute(info, 4)); geo.setAttribute('aW', new THREE.BufferAttribute(w, 2)); geo.setAttribute('aY2', new THREE.BufferAttribute(y2, 1));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    // drawn in the opaque queue with blending (as the veil): after the city and the veil, before the vehicles, so trains
    // and buses always sit on their lines, and in a focus view the lit network reads over the dimmed buildings
    const mat = new THREE.ShaderMaterial({ uniforms: { ...U, ...this.uni }, vertexShader: VERT, fragmentShader: FRAG, transparent: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor, depthWrite: false, depthTest: true, side: THREE.DoubleSide });
    this.mats.push(mat);
    const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = order; m.matrixAutoUpdate = false; m.userData.groupOf = groupOf; m.userData.n = 1; this.group.add(m);
    return m;
  }

  // ---------------------------------------------------------------- per frame
  private update(dt: number) {
    this.fleet.lines.visible = false;
    if (!this.colorsFromWorker && transit.routeList && this.loaded) this.recolor();
    const f = focus.get(), mpp = this.en.mpp, u = this.uni, cam = this.en.rig.cam;
    u.uMpp.value = mpp; u.uPxK.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, this.en.canvas.clientHeight);
    const k = 1 - Math.exp(-dt * 4);
    u.uFocusOn.value += ((f === 'all' ? 0 : 1) - u.uFocusOn.value) * k;
    const net = f !== 'all' && focus.network();
    this.veilK += ((f === 'all' ? 0 : net ? 0.8 : 0.62) - this.veilK) * k;
    // network view: plain buildings (no windows, no colour) under the veil, so the city reads almost black and white
    if (net !== this.plainOn) { this.plainOn = net; U.uPlain.value = net ? 1 : plainPref(); } // leaving it restores the user's saved choice, read fresh
    (this.veil.material as THREE.ShaderMaterial).uniforms.uK.value = this.veilK; this.veil.visible = this.veilK > 0.005;
    // layer switches, and the bus network only close up (or in the bus view)
    const on = (m: Mode) => (layer(LAYER_OF[m])?.on ?? true) ? 1 : 0;
    const busA = f === 'bus' ? 1 : smooth(9, 4.5, mpp);
    u.uShowA.value.set(on('ubahn'), on('sbahn'), on('tram') * (f === 'tram' ? 1 : smooth(60, 25, mpp)));
    u.uShowB.value.set(on('bus') * busA, on('ferry'), on('rail'));
    if (this.bus) this.bus.visible = busA * on('bus') > 0.01;
    u.uDay.value = 1.05 + 0.25 * (1 - U.uNight.value);
    // the focused network reads over the buildings, as in the classic focus view; tunnels too in the x-ray view
    const top = u.uFocusOn.value > 0.5 || U.uXray.value > 0.3;
    for (const m of this.mats) if (m.depthTest === top) { m.depthTest = !top; m.needsUpdate = true; }
    // the selected vehicle's line
    const sel = this.app.sel?.t === 'entity' ? this.app.sel.id : null, se = sel ? this.fleet.tracks.get(sel)?.e ?? this.live.entities.get(sel) : null;
    const sk = se?.source === 'transit' ? String(se.props.lineKey ?? '') : '';
    u.uSel.value = sk && this.byKey.has(sk) ? this.byKey.get(sk)!.idx : -1;
    if (sel?.startsWith('transit:')) this.loadTrip(sel); else this.trip = null;
    this.overlay(mpp, f, sk);
  }

  private updateHalos() {
    const g = this.halo.geometry, P = g.getAttribute('position') as THREE.BufferAttribute, C = g.getAttribute('col') as THREE.BufferAttribute, f = focus.get(), mpp = this.en.mpp;
    let n = 0;
    for (const t of this.fleet.visible) {
      if (n >= 3999) break;
      if (t.e.source !== 'transit' && t.e.id !== this.fleet.selected) continue;
      const selected = t.e.id === this.fleet.selected, dm = !selected && dimmed(t.e, f);
      if (dm) continue;
      const sc = this.fleet.scaleOf(t, mpp);
      P.setXYZ(n, t.x, t.y + 1.6 * sc, t.z);
      // buses as red dots (their lines are purple, a purple dot would vanish on them), unless coloured by delay
      const c = t.kind === 'bus' && focus.colorBy() === 'line' ? BUS_DOT : t.color;
      // rail/tram/ferry: +4 tells the shader to draw a white centre ringed in the line colour (line colouring only)
      const inv = t.kind !== 'bus' && focus.colorBy() === 'line' ? 4 : 0;
      C.setXYZW(n++, c.r, c.g, c.b, (selected ? 2 : f !== 'all' ? 1 : t.kind === 'bus' ? 0.85 : 0.8) + inv);
    }
    for (const a of [P, C]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = n > 0; }
    g.setDrawRange(0, n);
    const m = this.halo.material as THREE.ShaderMaterial; // discs until street level (models take over below ~0.8 m/px); city-wide a little lighter, less clutter, but a network view shows one mode only: keep its vehicles crisp
    m.uniforms.uCore.value = smooth(0.5, 0.8, mpp) * (focus.get() !== 'all' ? 1 : 1 - 0.4 * smooth(9, 16, mpp)); m.uniforms.uSize.value = Math.max(16, Math.min(26, 12 + 7 / Math.sqrt(Math.max(0.2, mpp)))) * Math.min(2, devicePixelRatio) * (f !== 'all' ? 1.45 : 1); // bigger in a network view, so a train stands out on its own glowing line
  }

  // ---------------------------------------------------------------- badges, stations, stops (DOM)
  private makeBadges() {
    const lines = this.groups.flatMap((g) => g.polys.map((p) => ({ xz: p.xz, text: g.mode === 'bus' && (['tram', 'ubahn', 'sbahn', 'rail'] as Mode[]).some((m) => this.byKey.has(lineKey(m, g.name))) ? `SEV ${g.name}` : g.name, line: g.key, mode: g.mode, color: g.color })));
    this.badges = badgeCandidates(lines);
    this.lastCam = '';
  }

  private stationList(): StationMark[] {
    if (transit.stationSeq === this.stationsSeq) return this.stations;
    this.stationsSeq = transit.stationSeq;
    this.stations = transit.stations.map((e) => {
      const m = Number(e.props.modes ?? 0), u = !!(m & MODE_BIT.ubahn), s = !!(m & MODE_BIT.sbahn), r = !!(m & MODE_BIT.rail), t = !!(m & MODE_BIT.tram), fe = !!(m & MODE_BIT.ferry);
      const icons = [s ? 's' : '', u ? 'u' : '', !u && !s && r ? 'r' : '', !u && !s && !r && fe ? 'f' : '', !u && !s && !r && !fe && t ? 't' : ''].filter(Boolean);
      const lines = (e.props.names as string[] | undefined)?.length ?? 0;
      return { id: e.id, station: Number(e.props.station), name: stationName(e.label ?? ''), x: toX(e.lon), z: toZ(e.lat), m, icons, major: u || s || r, prio: (u && s ? 300 : s ? 285 : u ? 280 : r ? 260 : fe ? 200 : 150) + Math.min(lines, 12) };
    });
    return this.stations;
  }

  private overlay(mpp: number, f: FocusId, selKey: string) {
    const W = this.en.canvas.clientWidth, H = this.en.canvas.clientHeight, cam = this.en.rig.cam, p = this.en.rig.pose;
    const night = U.uNight.value > 0.5 || U.uLamps.value > 0.6; this.el.classList.toggle('dark', night);
    this.labels.el.style.filter = f === 'all' ? '' : 'opacity(.35)';
    const key = [p.x.toFixed(0), p.z.toFixed(0), p.dist.toFixed(0), p.az.toFixed(1), p.tilt.toFixed(1), W, H, f, selKey, transit.stationSeq, this.trip?.d?.next ?? -1, this.app.sel?.t === 'entity' ? this.app.sel.id : ''].join('|');
    const v = new THREE.Vector3(), far = p.dist * 2.2;
    const proj = (x: number, z: number, lift: number): [number, number] | null => {
      v.set(x, Math.max(0, this.en.city.height(x, z)) + lift, z); if (v.distanceTo(cam.position) > far) return null;
      v.project(cam); if (v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) return null; return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
    };
    if (key !== this.lastCam && performance.now() - this.placedAt > 220) {
      this.placedAt = performance.now();
      this.lastCam = key;
      const items: ScreenItem[] = [], what: (['b', Badge] | ['s', StationMark] | ['n', StopMark])[] = [];
      // the selected vehicle's next stops come first
      const stops = this.stopMarks();
      for (const s of stops) { const q = proj(s.x, s.z, 3); if (!q) continue; items.push({ x: q[0] + 40, y: q[1], hw: 46 + s.name.length * 3.2, hh: 10, prio: 1000 - s.i }); what.push(['n', s]); }
      // stations: U/S from city zoom, names closer; tram stops only close up
      const showSt = layer('stations')?.on !== false && f !== 'bus' && f !== 'bikes';
      if (showSt) for (const s of this.stationList()) {
        if (f === 'ubahn' && !(s.m & MODE_BIT.ubahn)) continue;
        if (f === 'sbahn' && !(s.m & MODE_BIT.sbahn)) continue;
        if (f === 'rail' && !(s.m & MODE_BIT.rail)) continue;
        if (f === 'ferry' && !(s.m & MODE_BIT.ferry)) continue;
        if (f === 'tram' && !(s.m & MODE_BIT.tram)) continue;
        const lim = s.major ? (f === 'all' ? 11 : 13) * (s.prio >= 290 ? 1.6 : 1) : f === 'tram' ? 6 : 2.4; if (mpp > lim) continue;
        const named = s.major ? mpp < (f === 'all' ? 4.5 : 8) : mpp < 1.2;
        const q = proj(s.x, s.z, 4); if (!q) continue;
        s.named = named; const iw = s.icons.length * 16;
        items.push({ x: q[0] + (named ? (iw + s.name.length * 6.6) / 2 - iw / 2 : 0), y: q[1], hw: named ? (iw + s.name.length * 6.6 + 6) / 2 : iw / 2 + 1, hh: 9, prio: s.prio + (named ? 0 : 0) }); what.push(['s', s]);
      }
      // line badges
      const railOn = mpp < 40, tramOn = f === 'tram' ? mpp < 30 : mpp < 9, busOn = f === 'bus' ? mpp < 9 : mpp < 3.2;
      for (const b of this.badges) {
        if (selKey ? b.line !== selKey : !modeInFocus(b.mode, f)) continue;
        if (!selKey) { if (b.mode === 'bus' ? !busOn : b.mode === 'tram' ? !tramOn : b.mode === 'rail' ? mpp > 12 && f === 'all' : !railOn) continue; }
        if (!(layer(LAYER_OF[b.mode as Mode])?.on ?? true)) continue;
        const q = proj(b.x, b.z, 2); if (!q) continue;
        items.push({ x: q[0], y: q[1], hw: (b.text.length * 7.2 + 12) / 2, hh: 10, prio: b.prio, line: b.line }); what.push(['b', b]);
      }
      const keep = declutter(items, { W, H, taken: this.hudBoxes(W, H), max: 130, sameLine: 170 });
      this.placed = { badges: [], stations: [], stops: [] };
      for (const i of keep) { const [t, o] = what[i]; if (t === 'b') this.placed.badges.push(o); else if (t === 's') this.placed.stations.push(o); else this.placed.stops.push(o); }
      this.sync();
    }
    // position every frame
    for (const el of this.pool.values()) {
      const o = (el as any).o as { x: number; z: number }, lift = (el as any).lift as number, q = proj(o.x, o.z, lift);
      if (!q) { el.classList.remove('in'); continue; }
      const dx = (el as any).dx ?? 0; el.style.transform = `translate(${(q[0] + dx).toFixed(1)}px,${q[1].toFixed(1)}px) translate(${(el as any).ax ?? '-50%'},-50%)`;
    }
  }

  /** Screen boxes of the HUD's visible panels (badges and names keep clear of them). */
  private hudBoxes(W: number, H: number): [number, number, number, number][] {
    const out: [number, number, number, number][] = [], ui = document.getElementById('ui');
    if (!ui || document.body.classList.contains('ambient')) return out;
    for (const e of ui.querySelectorAll<HTMLElement>(':scope > *, :scope > * > *')) {
      if (e.hidden) continue; const r = e.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.width * r.height > W * H * 0.4) continue;
      const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.2) continue;
      out.push([r.left - 4, r.top - 4, r.right + 4, r.bottom + 4]);
    }
    return out;
  }

  /** Brings the DOM pool in line with what was placed. */
  private sync() {
    const want = new Map<string, () => HTMLElement>(), selId = this.app.sel?.t === 'entity' ? this.app.sel.id : null;
    for (const b of this.placed.badges) want.set(`b:${b.line}:${b.x.toFixed(0)}:${b.z.toFixed(0)}`, () => {
      const e = document.createElement('div'), r = b.mode === 'ubahn' || b.mode === 'sbahn' || b.mode === 'rail';
      e.className = 'tm-b' + (r ? ' r' : ''); e.textContent = b.text; e.style.background = b.color; e.style.color = inkOn(b.color);
      Object.assign(e, { o: b, lift: 2 }); return e;
    });
    for (const s of this.placed.stations) want.set(`s:${s.id}:${s.named ? 1 : 0}`, () => {
      const e = document.createElement('div'); e.className = 'tm-s' + (s.named ? '' : ' sm');
      for (const ic of s.icons) { const i = document.createElement('i'); i.className = ic; i.textContent = ic === 't' ? '' : ic.toUpperCase(); e.append(i); }
      if (s.named) { const n = document.createElement('span'); n.textContent = s.name; e.append(n); }
      e.title = s.name; e.addEventListener('click', (ev) => { ev.stopPropagation(); this.app.select({ t: 'entity', id: s.id }); });
      Object.assign(e, { o: s, lift: 4, ax: s.named ? `-${s.icons.length * 8 + 2}px` : '-50%' }); return e;
    });
    for (const s of this.placed.stops) want.set(`n:${s.station}:${s.eta}`, () => {
      const e = document.createElement('div'); e.className = 'tm-n' + (s.target ? ' target' : ''); e.style.setProperty('--c', s.color);
      const b = document.createElement('b'), n = document.createElement('span'); n.textContent = s.name; if (s.eta) { const m = document.createElement('em'); m.textContent = s.eta; n.append(m); }
      e.append(b, n); e.addEventListener('click', (ev) => { ev.stopPropagation(); const st = this.stationList().find((x) => x.station === s.station); if (st) this.app.select({ t: 'entity', id: st.id }); });
      Object.assign(e, { o: s, lift: 3, ax: '-7px' }); return e;
    });
    for (const [k, e] of this.pool) if (!want.has(k)) { e.classList.remove('in'); if (!(e as any).dying) { (e as any).dying = setTimeout(() => { if (!e.classList.contains('in')) { e.remove(); this.pool.delete(k); } (e as any).dying = 0; }, 380); } }
    for (const [k, mk] of want) {
      let e = this.pool.get(k);
      if (!e) { e = mk(); this.pool.set(k, e); this.el.append(e); void e.offsetWidth; } e.classList.add('in');
      if (k.startsWith('s:')) e.classList.toggle('on', (e as any).o.id === selId);
    }
  }

  // ---------------------------------------------------------------- the selected vehicle's trip
  private loadTrip(id: string) {
    const now = Date.now();
    if (this.trip?.id === id && (this.trip.busy || now - this.trip.at < 15e3)) return;
    const t: { id: string; at: number; d: TripDetail | null; busy: boolean } = { id, at: now, d: this.trip?.id === id ? this.trip.d : null, busy: true }; this.trip = t;
    transitApi.trip(id.slice(8)).then((d) => { if (this.trip === t) { t.d = d; this.lastCam = ''; } }).catch(() => {}).finally(() => { t.busy = false; t.at = Date.now(); });
  }
  private stopMarks(): StopMark[] {
    const d = this.trip?.d; if (!d) return [];
    const now = Date.now() / 1000, col = vividHex(d.color), out: StopMark[] = [], st = this.stationList();
    for (let i = Math.max(0, d.next); i < d.stops.length && out.length < 14; i++) {
      const s = d.stops[i], t = s.p ?? s.t, min = Math.round((t - now) / 60);
      const near = st.find((x) => Math.abs(x.x - toX(s.lon)) < 120 && Math.abs(x.z - toZ(s.lat)) < 120 && x.name === stationName(s.name));
      out.push({ i: out.length, x: toX(s.lon), z: toZ(s.lat), name: stationName(s.name), eta: min <= 0 ? 'now' : min < 90 ? `${min} min` : '', color: col, station: near?.station ?? -1, target: !!near && this.target?.stopId === near.station && Date.now() < this.target.until });
    }
    return out;
  }

  // ---------------------------------------------------------------- focus and options
  private applyFocus(f: FocusId) {
    const m = focusMask(f); this.uni.uLitA.value.set(m[0], m[1], m[2]); this.uni.uLitB.value.set(m[3], m[4], m[5]);
    const bikes = layer('bikes');
    if (f !== 'all' && !this.saved) this.saved = { worldVisible: this.world.group.visible, bikesOn: bikes?.on ?? true, bikesFar: bikes?.far ?? 1.4, xray: this.fleet.xray, quiet: Object.fromEntries(QUIET.map((id) => [id, layer(id)?.on ?? false])) };
    if (this.saved) {
      // the transit views keep only transit on the map (as in classic); the bike view brings the docks out from further away
      this.world.group.visible = f === 'all' || f === 'bikes' ? this.saved.worldVisible : false;
      if (bikes) { bikes.on = f === 'bikes' ? true : this.saved.bikesOn; bikes.far = f === 'bikes' ? 6 : this.saved.bikesFar; }
      // the U-Bahn view looks a little through the ground, so trains in their tunnels show
      this.fleet.xray = f === 'ubahn' ? Math.max(this.saved.xray, 0.4) : this.saved.xray;
      // the Wall's glowing course, its pieces and the Christmas markets would shine through the dim: off in a focus view
      for (const id of QUIET) { const l = layer(id); if (l) l.on = f === 'all' ? this.saved.quiet[id] : false; }
      this.world.invalidate();
      if (f === 'all') this.saved = null;
    }
    if (f !== 'all') this.ease(f);
    this.lastCam = '';
  }
  /** As in the classic app: only when the camera is far off for the view (very close or far out). */
  private ease(f: FocusId) {
    const mpp = this.en.mpp, [lo, hi, to] = f === 'bikes' ? [0, 3.2, 1.6] : f === 'bus' ? [0.6, 14, 5] : [1.2, 60, 18];
    if (mpp >= lo && mpp <= hi) return;
    const cam = this.en.rig.cam, dist = (to * this.en.canvas.clientHeight) / (2 * Math.tan((cam.fov * Math.PI) / 360));
    this.en.rig.flyTo({ dist }, 1.4);
  }
  private applyColorBy(_c: ColorBy) { this.lastCam = ''; }

  // ---------------------------------------------------------------- API (the HUD)
  /** Show one kind of transport: its lines and vehicles lit, the rest of the city dimmed and desaturated. */
  setFocus(f: FocusId) { focus.set(f); }
  getFocus(): FocusId { return focus.get(); }
  /** Subscribe to focus changes (returns an unsubscribe function). */
  onFocus(l: (f: FocusId) => void) { return focus.on(l); }
  /** Vehicles in their line colours ('line', default) or by their delay ('delay'). */
  setColorBy(c: ColorBy) { focus.setColorBy(c); }
  getColorBy(): ColorBy { return focus.colorBy(); }
  /** The station sign nearest a screen point (CSS px), within r px: a tap on the map near a station opens the station. */
  stationAt(px: number, py: number, r = 24): { id: string; d: number } | null {
    const cam = this.en.rig.cam, w = this.en.canvas.clientWidth, h = this.en.canvas.clientHeight, v = new THREE.Vector3();
    let best: StationMark | null = null, bd = r * r;
    for (const s of this.placed.stations) {
      v.set(s.x, Math.max(0, this.en.city.height(s.x, s.z)) + 3, s.z).project(cam); if (v.z > 1) continue;
      const dx = ((v.x + 1) / 2) * w - px, dy = ((1 - v.y) / 2) * h - py, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = s; }
    }
    return best ? { id: best.id, d: Math.sqrt(bd) } : null;
  }
  /** Select a vehicle (opens its card, highlights its line and next stops); `fly` flies to it and follows it. */
  selectVehicle(id: string, fly = true): boolean {
    const vid = id.startsWith('transit:') ? id : 'transit:' + id;
    if (!this.fleet.tracks.has(vid) && !this.live.entities.has(vid)) return false;
    this.app.select({ t: 'entity', id: vid }, fly); return true;
  }
  /**
   * "Where is my bus right now": selects the vehicle and frames it together with the station (a departure row's stop),
   * which pulses among the vehicle's upcoming stops. `stopId`: a station id (123), 'vbb:123' or 'transit-station:123'.
   * False when the vehicle is not on the map (not running yet, or out of the timetable window).
   */
  frameVehicleAndStop(vehicleId: string, stopId: string | number): boolean {
    const vid = vehicleId.startsWith('transit:') ? vehicleId : 'transit:' + vehicleId, sid = Number(String(stopId).replace(/^(vbb:|transit-station:)/, ''));
    const t = this.fleet.tracks.get(vid), e = t?.e ?? this.live.entities.get(vid); if (!e) return false;
    const vx = t ? t.x : toX(e.lon), vz = t ? t.z : toZ(e.lat);
    const st = this.stationList().find((s) => s.station === sid) ?? (() => { const s = this.live.entities.get('transit-station:' + sid); return s ? { x: toX(s.lon), z: toZ(s.lat) } : null; })();
    this.app.select({ t: 'entity', id: vid }, false);
    const rig = this.en.rig; rig.follow = null;
    if (!st) { rig.flyTo({ x: vx, z: vz, dist: Math.min(rig.goal.dist, 1800) }, 1.6); return true; }
    this.target = { stopId: sid, until: Date.now() + 120e3 }; this.lastCam = '';
    const sep = Math.hypot(st.x - vx, st.z - vz), cam = rig.cam, fit = Math.min(1, cam.aspect);
    const dist = Math.max(700, Math.min(30000, (sep * 1.7) / (2 * Math.tan((cam.fov * Math.PI) / 360)) / fit));
    rig.flyTo({ x: (vx + st.x) / 2, z: (vz + st.z) / 2, dist }, 1.8);
    return true;
  }
  /** True once the lines are built (tests and screenshots wait for it). */
  ready() { return this.loaded; }
  /** Numbers for checks: lines, badges and markers placed. */
  stats() { return { lines: this.groups.length, polylines: this.groups.reduce((s, g) => s + g.polys.length, 0), badges: this.placed.badges.length, stations: this.placed.stations.length, stops: this.placed.stops.length, focus: focus.get(), colorBy: focus.colorBy(), workerColors: this.colorsFromWorker }; }
  /** The focus views, for the HUD's buttons. */
  views() { return FOCUS_VIEWS; }
}

interface StationMark { id: string; station: number; name: string; x: number; z: number; m: number; icons: string[]; major: boolean; prio: number; named?: boolean }
interface StopMark { i: number; x: number; z: number; name: string; eta: string; color: string; station: number; target: boolean }


/** The one transit map, once BerlinCity has made it. */
export let transitMap: TransitMap | null = null;
export function installTransitMap(en: Engine, live: Live, fleet: Fleet, world: World, app: App, labels: Labels): TransitMap {
  transitMap ??= new TransitMap(en, live, fleet, world, app, labels);
  setTimeout(() => { const lb = (window as any).lb; if (lb) lb.transitMap = transitMap; }, 0);
  return transitMap;
}
