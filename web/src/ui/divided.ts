// "Divided Berlin" view: one switch (in the Berlin Wall card, and under the Wall layer in the Layers sheet) that shows
// the city of 1961–1989: the Wall's course, the four sectors and the border crossings, the surviving Wall pieces and
// the 1953 aerial photos, with the modern live layers dimmed, and flies to an overview of the whole divided city.
// Switching it off restores the layers and the camera as they were. Attached once by the HUD (ui/hud.ts).
import type maplibregl from 'maplibre-gl';
import type { Layer } from '@deck.gl/core';
import type { LayerController } from '../core/types.ts';

/** The historical layers the view switches on (ids of wall.ts, wall-sectors.ts, wall-pieces.ts, wall-aerial.ts). */
export const DIVIDED_LAYERS = ['wall', 'wallsectors', 'wallpieces', 'aerial1953'];
/** Opacity factor for every other layer while the view is on. */
const DIM = 0.35;

let map: maplibregl.Map | null = null;
let controllers: LayerController[] = [];
let saved: { vis: Map<string, boolean>; cam: maplibregl.CameraOptions; orig: Map<LayerController, LayerController['deckLayers']> } | null = null;
const subs = new Set<(on: boolean) => void>();

function dim(c: LayerController, orig: LayerController['deckLayers']): LayerController['deckLayers'] {
  return (now) => orig.call(c, now).map((l: Layer) => l.clone({ opacity: (((l.props as any).opacity as number | undefined) ?? 1) * DIM } as any));
}

export const dividedView = {
  attach(m: maplibregl.Map, cs: LayerController[]) { map = m; controllers = cs; },
  active: () => saved !== null,
  onChange(cb: (on: boolean) => void) { subs.add(cb); return () => subs.delete(cb); },
  toggle() { dividedView.set(!saved); },
  set(on: boolean) {
    if (!map || on === (saved !== null)) return;
    if (on) {
      const c = map.getCenter();
      saved = { vis: new Map(), cam: { center: [c.lng, c.lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() }, orig: new Map() };
      for (const ctl of controllers) {
        if (DIVIDED_LAYERS.includes(ctl.id)) {
          saved.vis.set(ctl.id, ctl.visible);
          if (!ctl.visible) ctl.setVisible(true);
        } else if (ctl.id !== 'atmosphere') {
          saved.orig.set(ctl, ctl.deckLayers);
          ctl.deckLayers = dim(ctl, ctl.deckLayers);
        }
      }
      // the whole ring of West Berlin plus the East's centre, from the south, gently tilted
      const phone = window.innerWidth < 700;
      map.flyTo({ center: phone ? [13.37, 52.5] : [13.355, 52.497], zoom: phone ? 9.75 : 10.65, pitch: 38, bearing: 0, duration: 2400, essential: true });
    } else {
      const s = saved!;
      saved = null;
      for (const [ctl, orig] of s.orig) ctl.deckLayers = orig;
      for (const ctl of controllers) {
        const was = s.vis.get(ctl.id);
        if (was !== undefined && ctl.visible !== was) ctl.setVisible(was);
      }
      map.flyTo({ ...s.cam, duration: 1800, essential: true });
    }
    subs.forEach((f) => f(on));
  },
};
