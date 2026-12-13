// Power grid: Germany's live generation mix, renewable share and day-ahead price (Energy-Charts / SMARD, served by
// /api/feeds/energy-charts). National data with no map geometry: this layer only feeds the HUD (stat tiles, a legend
// of the mix with GW and shares, and a one-line summary).
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta } from '../../core/types.ts';
import type { PowerData, SourceKind } from '../../../../server/src/feeds/power.ts';
import { fmtTime, pollFeed } from './_glow.ts';

const POLL_MS = 5 * 60_000;

export const KIND_COLOR: Record<SourceKind, string> = {
  wind: '#7cc8ff', solar: '#ffd24a', hydro: '#3f8cff', biomass: '#7ccf6a',
  lignite: '#a07a55', coal: '#6f7080', gas: '#ff8a5c', oil: '#c46a40', other: '#a0a8b8',
};

const gw = (mw: number) => `${(mw / 1000).toFixed(1)} GW`;

export default function createPowerLayer(): LayerController {
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading power grid…' };

  function update(e: { updated: number | null; stale: boolean; error?: string | null; data: PowerData | null }) {
    const d = e.data;
    if (!d) {
      meta = { ...meta, updated: e.updated, stale: true, error: e.error ?? null, summary: e.error ? 'Power data unavailable' : meta.summary };
      return;
    }
    const share = d.renewableShareLoad;
    const total = d.generationMw || 1;
    const price = d.price ? d.price.eurMwh / 10 : null; // €/MWh → ct/kWh
    const top = d.mix[0];
    meta = {
      updated: e.updated,
      stale: e.stale,
      error: e.error ?? null,
      summary: `${share !== null ? `${Math.round(share)}% renewable` : `${top.label} leads`} · wind ${gw(d.windMw)}${d.solarMw > 50 ? ` · solar ${gw(d.solarMw)}` : ''}${price !== null ? ` · ${price.toFixed(1)} ct/kWh` : ''} · Germany, ${fmtTime(d.t)}`,
      stats: {
        ...(share !== null ? { Renewables: `${Math.round(share)}%` } : {}),
        Wind: gw(d.windMw),
        Solar: gw(d.solarMw),
        ...(price !== null ? { Price: `${price.toFixed(1)} ct/kWh` } : {}),
        ...(d.loadMw !== null ? { Demand: gw(d.loadMw) } : {}),
      },
      legend: d.mix.filter((m) => m.mw / total >= 0.005).map((m) => ({
        color: KIND_COLOR[m.kind],
        label: `${m.label} · ${gw(m.mw)} · ${Math.round((m.mw / total) * 100)}%`,
      })),
    };
  }

  const ctrl: LayerController = {
    id: 'power',
    label: 'Power grid',
    color: '#9be15d',
    group: 'City',
    visible: true,
    start(_m: maplibregl.Map) {
      pollFeed<PowerData>('energy-charts', POLL_MS, update);
    },
    setVisible(v) { ctrl.visible = v; },
    meta: () => meta,
    deckLayers: () => [],
  };
  return ctrl;
}
