// Every connector the app runs: the core layers plus all plug-in feeds (server/src/feeds/*.ts).
import type { Connector } from './connector.ts';
import { brightskyRadar } from '../connectors/brightsky-radar.ts';
import { nextbike } from '../connectors/nextbike.ts';
import { brightskyWeather } from '../connectors/brightsky-weather.ts';
import { vbbGtfsRt } from '../connectors/vbb-gtfsrt.ts';
import { openMeteoClouds } from '../connectors/openmeteo-clouds.ts';
import { FEED_MODULES } from '../feeds/_registry.ts';

export function allConnectors(disable?: RegExp | null): Connector<any>[] {
  const core: Connector<any>[] = [brightskyRadar, nextbike, brightskyWeather, vbbGtfsRt, openMeteoClouds];
  const feeds = Object.values(FEED_MODULES).flat().filter(Boolean);
  const all = [...core, ...feeds];
  const seen = new Set<string>();
  for (const c of all) {
    if (seen.has(c.id)) throw new Error(`duplicate connector id ${c.id}`);
    seen.add(c.id);
  }
  return disable ? all.filter((c) => !disable.test(c.id)) : all;
}
