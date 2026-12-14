// Weather warnings: official DWD warnings for Berlin (Bright Sky, served by /api/feeds/dwd-warnings).
// The server samples six points across the city; each point with an active warning casts a very soft, slowly pulsing
// light over its part of the city in the DWD level colour (yellow → orange → red → violet), and a calm ring wave rolls
// out over Berlin. A small floating label names the warnings over the area nearest the view; click it for details.
// No warnings: nothing is drawn.
import { TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import type { WarnArea, Warning, WarningsData } from '../../../../server/src/feeds/warnings.ts';
import { fmtDateTime, groundGlow, hexRgb, isDark, pollFeed, smooth, type RGB, CHARSET } from './_glow.ts';

const ID = 'warnings';
const POLL_MS = 3 * 60_000;
const BERLIN_C: [number, number] = [13.405, 52.515];

/** DWD warning level colours (level 1..4). */
export const LEVELS: { label: string; color: string }[] = [
  { label: 'Minor', color: '#ffd84d' },
  { label: 'Moderate', color: '#ff9a3c' },
  { label: 'Severe', color: '#ff4848' },
  { label: 'Extreme', color: '#b04cff' },
];
const LEVEL_RGB: RGB[] = LEVELS.map((l) => hexRgb(l.color));

const active = (w: Warning, now: number) => (!w.onset || Date.parse(w.onset) <= now) && (!w.expires || Date.parse(w.expires) > now);

export default function createWarningsLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let data: WarningsData | null = null;
  let selected: string | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading warnings…' };
  let env: { updated: number | null; stale: boolean; error?: string | null } = { updated: null, stale: true };
  let metaAt = 0;

  const warningsAt = (a: WarnArea) => (data?.warnings ?? []).filter((w) => w.areas.includes(a.name));
  const levelNow = (a: WarnArea, now: number) => Math.max(0, ...warningsAt(a).filter((w) => active(w, now)).map((w) => w.level));

  function buildMeta(now: number) {
    const ws = data?.warnings ?? [];
    const act = ws.filter((w) => active(w, now));
    const soon = ws.filter((w) => !active(w, now));
    const events = [...new Set(act.map((w) => w.event))];
    const until = act.map((w) => w.expires).filter(Boolean).sort().pop();
    const top = Math.max(0, ...act.map((w) => w.level));
    meta = {
      updated: env.updated,
      stale: env.stale,
      error: env.error ?? null,
      summary: !data
        ? env.error ? 'Warnings unavailable' : 'Loading warnings…'
        : act.length
          ? `${events.join(', ').replace(/^./, (c) => c.toUpperCase())}${until ? ` · until ${fmtDateTime(until)}` : ''}`
          : soon.length ? `No warning now · ${soon[0].event.toLowerCase()} from ${fmtDateTime(soon[0].onset)}` : 'No weather warnings for Berlin',
      stats: data ? { Warnings: act.length, ...(top ? { Level: LEVELS[top - 1].label } : {}), ...(soon.length ? { Upcoming: soon.length } : {}) } : undefined,
      legend: data
        ? ws.length
          ? ws.map((w) => ({ color: LEVELS[w.level - 1].color, label: `${w.event} · ${active(w, now) ? `until ${fmtDateTime(w.expires)}` : `from ${fmtDateTime(w.onset)}`}` }))
          : [{ color: '#7a8699', label: 'No active warnings' }]
        : undefined,
    };
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Weather warnings',
    color: '#ffb84d',
    group: 'Sky',
    visible: true,
    start(m) {
      map = m;
      pollFeed<WarningsData>('dwd-warnings', POLL_MS, (e) => {
        env = e;
        if (e.data) data = e.data;
        metaAt = 0;
      });
    },
    setVisible(v) { ctrl.visible = v; },
    meta() {
      const now = Date.now();
      if (now - metaAt > 5000) { buildMeta(now); metaAt = now; }
      return meta;
    },
    deckLayers(nowMs) {
      if (!data || !ctrl.visible || !map) return [];
      const areas = data.areas.map((a) => ({ a, lv: levelNow(a, nowMs) })).filter((x) => x.lv > 0);
      if (!areas.length) return [];
      const dark = isDark(nowMs);
      const t = nowMs / 1000;
      const breathe = 0.7 + 0.3 * (0.5 + 0.5 * Math.sin((t * Math.PI * 2) / 5.5));
      const top = Math.max(...areas.map((x) => x.lv));
      const zoom = map.getZoom();
      // Close up the tint covers the whole screen: keep it a whisper there.
      const zk = 1 - 0.55 * smooth((zoom - 11) / 3);
      const wave = (t % 7) / 7; // 0..1 expanding ring every 7 s
      const c = map.getCenter();
      const nearest = areas.reduce((b, x) => ((x.a.lon - c.lng) ** 2 * 0.37 + (x.a.lat - c.lat) ** 2 < (b.a.lon - c.lng) ** 2 * 0.37 + (b.a.lat - c.lat) ** 2 ? x : b));
      const labelled = [nearest];
      const layers: Layer[] = [
        groundGlow<{ a: WarnArea; lv: number }>({
          id: `${ID}-tint`, data: areas, dark, position: (x) => [x.a.lon, x.a.lat, 1],
          size: () => 26000,
          color: (x) => [...LEVEL_RGB[x.lv - 1], Math.round((dark ? 64 : 52) * breathe * zk)] as any,
          trigger: Math.floor(t * 8),
        }),
        groundGlow<number>({
          id: `${ID}-wave`, data: [top], dark, icon: 'ring', position: () => [BERLIN_C[0], BERLIN_C[1], 2],
          size: () => 8000 + wave * 52000,
          color: (lv) => [...LEVEL_RGB[lv - 1], Math.round((dark ? 120 : 90) * (1 - wave) * smooth(wave * 6) * zk)] as any,
          trigger: Math.floor(t * 20),
        }),
        new TextLayer<{ a: WarnArea; lv: number }>({
          id: `${ID}-label`, data: labelled,
          getPosition: (x) => [x.a.lon, x.a.lat, 260],
          getText: (x) => [...new Set(warningsAt(x.a).filter((w) => active(w, nowMs)).map((w) => w.event))].join(' · ').toUpperCase(),
          getSize: 11, sizeUnits: 'pixels', fontFamily: 'Mona Sans Variable, system-ui, sans-serif', fontWeight: 700,
          characterSet: CHARSET,
          getColor: (x) => (dark ? [...LEVEL_RGB[x.lv - 1], 235] : [70, 50, 10, 235]) as any,
          background: true, backgroundPadding: [8, 4],
          getBackgroundColor: (x) => (dark ? [18, 16, 10, 190] : [...LEVEL_RGB[x.lv - 1], 215]) as any,
          getBorderColor: (x) => [...LEVEL_RGB[x.lv - 1], 200] as any, getBorderWidth: 1,
          getTextAnchor: 'middle', getAlignmentBaseline: 'center',
          pickable: true,
          parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
          updateTriggers: { getText: Math.floor(t / 10), getColor: dark, getBackgroundColor: dark, getPosition: labelled.map((x) => x.a.name).join() },
        }),
      ];
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      if (!info.object || info.layer?.id !== `${ID}-label`) return null;
      const { a } = info.object as { a: WarnArea };
      const now = Date.now();
      const ws = warningsAt(a);
      const fields: [string, string][] = [];
      for (const w of ws) {
        fields.push([w.event, `${LEVELS[w.level - 1].label} · ${fmtDateTime(w.onset)} → ${fmtDateTime(w.expires)}${active(w, now) ? '' : ' (upcoming)'}`]);
        if (w.description) fields.push(['', w.description.replace(/\n+/g, ' ')]);
        if (w.instruction) fields.push(['Advice', w.instruction.replace(/\n+/g, ' ')]);
      }
      fields.push(['Area', `${a.name.replace(/^Berl\. - /, 'Berlin-')} (DWD warn cell${a.cell ? ` ${a.cell}` : ''})`]);
      const top = Math.max(1, ...ws.map((w) => w.level));
      return {
        kind: 'other',
        key: `warn:${a.name}`,
        title: ws.length === 1 ? ws[0].headline.replace(/^Official WARNING of /i, 'Warning: ').replace(/: (.)(.*)$/, (_m, x: string, y: string) => `: ${x}${y.toLowerCase()}`) : `${ws.length} weather warnings`,
        subtitle: `DWD · ${LEVELS[top - 1].label} · ${a.name.replace(/^Berl\. - /, 'Berlin-')}`,
        color: LEVELS[top - 1].color,
        fields,
        position: () => [a.lon, a.lat],
      };
    },
    setSelected(key) { selected = key; void selected; },
  };
  return ctrl;
}
