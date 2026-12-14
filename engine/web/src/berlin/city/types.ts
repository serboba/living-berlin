// The shapes of the Worker's city feeds, mirrored from server/src/feeds/* (the engine does not import server code; see
// adapters/aircraft.ts for the same pattern). Keep in step with: city-markets.ts, city-landmarks.ts, _commons.ts,
// berlin-wall.ts, _wall-pieces.ts, _sectors.ts, city-food.ts and shared/tours.ts (WikiPage).
import type { Hours } from './hours.ts';

/** server/src/feeds/_commons.ts CommonsPhoto: a Wikimedia Commons thumbnail with its credit. */
export interface CommonsPhoto { url: string; w: number; h: number; page: string; author: string; license: string; licenseUrl: string | null }

export interface Market { id: string; kind: 'xmas' | 'weekly'; lon: number; lat: number; name: string; district?: string; address?: string; hours: string; from?: string; to?: string; www?: string; notes?: string }
export interface MarketsData { xmasFetchedAt: number | null; osmBase: string | null; markets: Market[]; hours: Hours }

export type LandmarkKind = 'museum' | 'church' | 'memorial' | 'park' | 'square' | 'venue' | 'bridge' | 'building';
export interface Landmark { id: string; name: string; lon: number; lat: number; sitelinks: number; kind: LandmarkKind; description: string | null; extract: string | null; wiki: string | null; lang: 'en' | 'de' | null; photo?: CommonsPhoto | null; website?: string | null }
export interface LandmarksData { builtAt: number; landmarks: Landmark[]; photosAt?: number }

export type FlatLine = number[];
export type MemorialKind = 'site' | 'remnant' | 'tower' | 'victims' | 'memorial';
export interface WallMemorial { id: string; name: string; nameEn: string | null; kind: MemorialKind; lon: number; lat: number; dist: number; major: boolean; inscription: string | null; extract: string | null; wiki: string | null; website: string | null; openingHours: string | null }
export type PieceKind = 'original' | 'hinterland' | 'segment' | 'tower';
export interface WallPiece { id: string; osm: string[]; name: string; kind: PieceKind; paths: number[][]; lon: number; lat: number; lengthM: number; heightM: number | null; dist: number; area: string | null; near: string | null; description: string | null; mural: boolean; photo: CommonsPhoto | null }
export type SectorId = 'us' | 'uk' | 'fr' | 'su';
export interface Sector { id: SectorId; name: string; label: string; power: string; held: string; facts: string; districts: string[]; km2: number; at: [number, number]; polygons: number[][][] }
export interface OldDistrict { name: string; sector: SectorId; at: [number, number]; polygons: number[][][] }
export interface Crossing { id: string; name: string; between: string; lon: number; lat: number; who: string; mode: string; opened: string; closed: string; note: string | null; dist: number; posSource: string; extract: string | null; wiki: string | null }
export interface DividedData { sectors: Sector[]; districts: OldDistrict[]; crossings: Crossing[]; notes: string[]; about: Record<string, { extract: string; url: string }>; source: { ortsteile: number; builtAt: number } }
export interface WallData {
  builtAt: number; osmBase: string | null;
  wall: FlatLine[]; water: FlatLine[]; inner: FlatLine[]; border: FlatLine[]; strip: FlatLine[][];
  stats: { wallKm: number; innerKm: number; borderKm: number };
  about: { extract: string; url: string } | null;
  memorials: WallMemorial[];
  divided?: DividedData | null;
  pieces?: { builtAt: number; osmBase: string | null; list: WallPiece[] } | null;
}

/** [lon, lat, category index, name, opening-hours index (-1 = none), cuisine, OSM id] */
export type FoodPlace = [number, number, number, string, number, string, string];
export interface FoodData { osmBase: string | null; fetchedAt: number; source: string; categories: string[]; places: FoodPlace[]; oh: string[]; hours: Hours }

/** shared/tours.ts WikiPage, as /api/feeds/wikipedia-tours serves it. */
export interface WikiPage { title: string; description: string | null; extract: string | null; url: string; thumb: { url: string; w: number; h: number; file: string | null } | null; lang: string }
export interface TourWikiData { builtAt: number; pages: Record<string, WikiPage | null> }

/**
 * What a card's "From Wikipedia" box shows, given inline (App.wiki reads the same shape from /city/wiki/<id>.json in
 * Living Boston). `src` is the picture's own address (Commons thumbnails load straight from Wikimedia, as in the classic app).
 */
export interface WikiCard { id: string; name: string | null; text: string | null; about: string | null; url: string | null; picture: boolean; src?: string | null; by: string | null; licence: string | null; page: string | null }
export const wikiCard = (id: string, name: string, text: string | null, url: string | null, photo: CommonsPhoto | null | undefined): WikiCard =>
  ({ id, name, text, about: null, url, picture: !!photo, src: photo?.url ?? null, by: photo?.author ?? null, licence: photo?.license ?? null, page: photo?.page ?? null });
