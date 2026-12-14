// Wikipedia summaries for the guided tours and viewpoints (shared/tours.ts): lead paragraph, short description and
// page image of each article, from the Wikipedia REST summary API (text CC BY-SA 4.0). Served at
// /api/feeds/wikipedia-tours, so browsers never call Wikipedia's API themselves (thumbnails load from
// upload.wikimedia.org like any embedded image). ~35 articles, rebuilt weekly, cached via core/store.ts; requests are
// sequential with a pause between them (Wikimedia etiquette: descriptive User-Agent, low rate).
import { USER_AGENT, type Connector } from '../core/connector.ts';
import { DAY_MS, HOUR_MS, readCache, writeCache } from './_city.ts';
import { parseWikiKey, wikiKeys, type TourWikiData, type WikiKey, type WikiPage } from '../../../shared/tours.ts';

const CACHE = 'tour-wiki.json';
const MAX_AGE = 7 * DAY_MS;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Summary {
  title?: string; description?: string; extract?: string;
  thumbnail?: { source?: string; width?: number; height?: number };
  content_urls?: { desktop?: { page?: string } };
}

/** File description page (licence, author) of a Wikimedia thumbnail URL: …/commons/thumb/a/a6/<File>/330px-<File>. */
export function commonsFile(thumbUrl: string): string | null {
  const m = /\/wikipedia\/(commons|[a-z]{2,3})\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?]+)/.exec(thumbUrl);
  if (!m) return null;
  const host = m[1] === 'commons' ? 'commons.wikimedia.org' : `${m[1]}.wikipedia.org`;
  return `https://${host}/wiki/File:${m[2]}`;
}

export function toPage(lang: string, j: Summary): WikiPage | null {
  if (!j.title) return null;
  const ex = (j.extract ?? '').replace(/\s+/g, ' ').trim();
  const th = j.thumbnail;
  return {
    title: j.title,
    description: j.description ?? null,
    extract: ex ? (ex.length > 1100 ? ex.slice(0, 1099).replace(/\s+\S*$/, '') + '…' : ex) : null,
    url: j.content_urls?.desktop?.page ?? `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(j.title.replace(/ /g, '_'))}`,
    // a logo is not a photo of the place (Fernsehturm, Jewish Museum): no picture then
    thumb: th?.source && /^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(th.source) && !/logo/i.test(th.source.split('?')[0])
      ? { url: th.source, w: th.width ?? 0, h: th.height ?? 0, file: commonsFile(th.source) }
      : null,
    lang,
  };
}

async function summary(key: WikiKey): Promise<WikiPage | null> {
  const { lang, title } = parseWikiKey(key);
  const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return null;
    if (res.status === 429 && attempt < 2) { await sleep(4000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${lang}.wikipedia.org`);
    return toPage(lang, (await res.json()) as Summary);
  }
}

let mem: TourWikiData | null = null;

async function build(): Promise<TourWikiData> {
  const pages: Record<WikiKey, WikiPage | null> = {};
  let fails = 0;
  for (const k of wikiKeys()) {
    try { pages[k] = await summary(k); } catch (e) {
      fails++;
      pages[k] = mem?.pages[k] ?? null; // keep last week's text if Wikipedia hiccups
    }
    await sleep(350);
  }
  const n = Object.values(pages).filter(Boolean).length;
  if (!n) throw new Error('Wikipedia: no summaries');
  console.log(`[wikipedia-tours] ${n}/${wikiKeys().length} summaries (${fails} failed)`);
  return { builtAt: Date.now(), pages };
}

export async function fetchTourWiki(): Promise<TourWikiData> {
  if (!mem) mem = readCache<TourWikiData>(CACHE)?.data ?? null;
  // Rebuild when stale or when shared/tours.ts gained an article.
  const missing = mem ? wikiKeys().some((k) => !(k in mem!.pages)) : true;
  if (mem && !missing && Date.now() - mem.builtAt < MAX_AGE) return mem;
  try {
    mem = await build();
    writeCache(CACHE, mem, mem.builtAt);
  } catch (e) {
    if (!mem) throw e;
    console.warn(`[wikipedia-tours] rebuild failed, keeping the build from ${new Date(mem.builtAt).toISOString()}`);
  }
  return mem;
}

const tourWiki: Connector<TourWikiData> = {
  id: 'wikipedia-tours',
  intervalMs: 6 * HOUR_MS, // checks the weekly cache; Wikipedia is only asked when the build is 7 days old
  attribution: 'Tours & viewpoints: text and photos from Wikipedia (CC BY-SA 4.0; photo licences on each file page)',
  fetch: fetchTourWiki,
};

export default tourWiki;
