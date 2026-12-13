// Contracts between the app shell (web/src/main.ts), the map style, the data layers and the HUD.
// Keep these stable: several modules are developed in parallel against them.
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';

export type LayerId = 'transit' | 'bikes' | 'radar';

export interface LayerMeta {
  updated: number | null; // ms epoch of the last successful upstream fetch (server-side)
  stale: boolean;
  error?: string | null;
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
  /** Start polling the server API. Called once after the map has loaded. */
  start(map: maplibregl.Map): void;
  setVisible(v: boolean): void;
  /** deck.gl layers for the current frame. Called ~30–60 times a second while animating. */
  deckLayers(nowMs: number): Layer[];
  meta(): LayerMeta;
  /** Turn a deck.gl pick into a Selection, or null if this pick is not ours. */
  select?(info: PickingInfo): Selection | null;
  /** Highlight the selected object (or clear with null). */
  setSelected?(key: string | null): void;
  /** Re-add MapLibre-native sources/layers after a style change (e.g. day/night switch). */
  onStyleLoad?(map: maplibregl.Map): void;
}

export async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}
