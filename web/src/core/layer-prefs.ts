// The user's own layer switches (Layers sheet), remembered across visits in localStorage. Only explicit switch
// clicks are saved; focus views, tours and the "Near me" card change visibility temporarily and are not.
// Layers the user never touched follow their default (LayerController.visible as created), so changing a default
// (e.g. heavy layers off for performance) reaches everyone who has not chosen otherwise.
const KEY = 'lb-layers-v1';

export function layerPrefs(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, boolean>) : {};
  } catch { return {}; }
}

export function saveLayerPref(id: string, visible: boolean): void {
  try { localStorage.setItem(KEY, JSON.stringify({ ...layerPrefs(), [id]: visible })); } catch { /* private mode */ }
}
