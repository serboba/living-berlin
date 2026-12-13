// Living Berlin on Cloudflare: static web app + transit index from Workers Static Assets, /api/* from the Hub
// Durable Object (cf/hub.ts), which polls all upstream feeds server-side so browsers never hit them directly.
import type { Env } from './env.ts';
export { Hub } from './hub.ts';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/healthz') return new Response('ok', { headers: { 'content-type': 'text/plain' } });
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
      const hub = env.HUB.get(env.HUB.idFromName('berlin'), { locationHint: 'weur' });
      return hub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
