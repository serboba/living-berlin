// Contracts between the app shell (web/src/main.ts), the map style, the data layers and the HUD.
// Keep these stable: several modules are developed in parallel against them.
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';

export type LayerId = 'transit' | 'bikes' | 'radar' | (string & {});

export interface LayerMeta {
  updated: number | null; // ms epoch of the last successful upstream fetch (server-side)
  stale: boolean;
  error?: string | null;
  /** Not live data (e.g. simulated traffic): the HUD shows "Simulated" instead of a live/stale status. */
  simulated?: boolean;
  /** One short line for the HUD, e.g. "1,024 vehicles · 977 live". */
  summary: string;
  /** Headline numbers for the HUD stat tiles, e.g. { Vehicles: 1024, 'On time': '82%' }. */
  stats?: Record<string, number | string>;
  /** Optional legend entries: colour + label (+ count). */
  legend?: { color: string; label: string; count?: number }[];
}

/** Something the user clicked on: shown in the HUD's info card. */
export interface Selection {
  kind: 'vehicle' | 'bikeStation' | 'other';
  key: string; // stable id, e.g. trip key or station name
  title: string; // "U2 → Pankow"
  subtitle?: string; // "U-Bahn · +2 min"
  color: string; // hex accent
  fields: [string, string][]; // label/value rows
  /** Current position; called every frame while selected (vehicles move). null = gone. */
  position(): [number, number] | null;
}

export interface LayerController {
  id: LayerId;
  label: string; // "Public transport"
  visible: boolean;
  /** Accent colour for the HUD card/switch (hex). */
  color?: string;
  /** HUD dock section. Core layers: 'Move' (transit, bikes), 'Sky' (radar, atmosphere). */
  group?: 'Move' | 'City' | 'Nature' | 'Sky';
  /** Start polling the server API. Called once after the map has loaded. */
  start(map: maplibregl.Map): void;
  setVisible(v: boolean): void;
  /** Focus view changed (see core/focus.ts): filter and emphasise this layer's content, e.g. transit shows only buses. */
  setFocus?(f: import('./focus.ts').FocusId): void;
  /** deck.gl layers for the current frame. Called ~30–60 times a second while animating. */
  deckLayers(nowMs: number): Layer[];
  meta(): LayerMeta;
  /** Turn a deck.gl pick into a Selection, or null if this pick is not ours. */
  select?(info: PickingInfo): Selection | null;
  /** Highlight the selected object (or clear with null). */
  setSelected?(key: string | null): void;
  /** Transit search: highlight one line (lineKey, e.g. "ubahn:U6") and dim the others; null clears. */
  highlightLine?(line: string | null): void;
  /** Transit search: the info-card selection for an object by key (a trip key), or null if it isn't on the map. */
  selectionFor?(key: string): Selection | null;
  /** Re-add MapLibre-native sources/layers after a style change (e.g. day/night switch). */
  onStyleLoad?(map: maplibregl.Map): void;
}

export async function getJSON<T>(url: string): Promise<T> {
  // A hung request (flaky mobile network) must fail so the next poll can retry, not block the layer forever.
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(45_000) : undefined;
  const r = await fetch(url, { cache: 'no-store', signal });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

/** Rain radar playback, implemented by the radar layer and driven by the HUD's timeline. */
export interface RadarTimeline {
  frames(): { t: Date; forecast: boolean }[];
  frameIndex(): number;
  setFrame(i: number): void;
  playing(): boolean;
  setPlaying(p: boolean): void;
  /** Subscribe to frame changes (for the HUD slider). Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
}

/** Current weather in Berlin (server: /api/weather, from Bright Sky / DWD). */
export interface WeatherNow {
  t: string; // ISO time of the observation
  temperature: number | null; // °C
  condition: string | null; // Bright Sky "condition": dry, fog, rain, sleet, snow, hail, thunderstorm
  icon: string | null; // Bright Sky "icon": clear-day, partly-cloudy-night, rain, ...
  cloudCover: number | null; // %
  windSpeed: number | null; // km/h
  windDirection: number | null; // degrees
  precipitation: number | null; // mm in the last 10/60 min as given
  station: string | null;
}
