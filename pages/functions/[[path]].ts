// Every request on living-berlin.pages.dev goes to the living-berlin-app Worker (pages, assets, /api/*).
interface Env { APP: { fetch(req: Request): Promise<Response> } }

export const onRequest = ({ request, env }: { request: Request; env: Env }): Promise<Response> => env.APP.fetch(request);
