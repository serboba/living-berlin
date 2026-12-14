// Living Berlin on Cloudflare: the static apps + transit index + baked city from Workers Static Assets, /api/* from the
// Hub Durable Object (cf/hub.ts), which polls all upstream feeds server-side so browsers never hit them directly.
// Site layout (Dec 2026): the 3D engine at /, the classic MapLibre app at /classic/, tiles at /city/, data at /data/.
// The engine used to live at /3d/: old links redirect to / (query kept; the #camera hash survives a redirect).
import type { Env } from './env.ts';
export { Hub } from './hub.ts';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/healthz') return new Response('ok', { headers: { 'content-type': 'text/plain' } });
    if (url.pathname === '/3d' || url.pathname.startsWith('/3d/')) return Response.redirect(new URL('/' + url.search, url).href, 301);
    if (url.pathname === '/classic') return Response.redirect(new URL('/classic/' + url.search, url).href, 301);
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
      const hub = env.HUB.get(env.HUB.idFromName('berlin'), { locationHint: 'weur' });
      return hub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
