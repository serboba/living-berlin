import type maplibregl from 'maplibre-gl';
import type { LayerController, RadarTimeline, Selection, WeatherNow } from '../core/types.ts';

export type ThemeMode = 'day' | 'golden' | 'dusk' | 'night';

export interface WeatherSource {
  get(): WeatherNow | null;
  onChange(cb: () => void): () => void;
}

export interface MountHudOptions {
  map: maplibregl.Map;
  controllers: LayerController[];
  radar: RadarTimeline | null;
  weather: WeatherSource | null;
  theme?: () => { mode: ThemeMode };
  credits: () => Promise<string[]>;
}

export interface Hud {
  /** Show the info card for a pick (null closes it and stops following). */
  showSelection(sel: Selection | null): void;
  /** Called when following starts (button) or stops (drag, Esc, close, selection gone). */
  onFollowChange(cb: (following: boolean) => void): void;
  /** 0..1; label is a short phrase like "Loading timetable". Monotonic. */
  setLoading(progress: number, label?: string): void;
  hideLoading(): void;
}

export interface CameraPreset {
  key: string;
  name: string;
  area: string;
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}
