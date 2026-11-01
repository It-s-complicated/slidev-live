import type { Handle } from '@sveltejs/kit/hooks';

export const handle: Handle = async ({ event, resolve }) => {
  if (!['127.0.0.1:3050', 'localhost:3050'].includes(event.url.host)) {
    return new Response('Unexpected host', { status: 403 });
  }
  // Remote commands carry JSON, so apply the same origin boundary as the
  // original gateway rather than relying on form-only CSRF protection.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method) && event.request.headers.get('origin') !== event.url.origin) {
    return new Response('Cross-origin mutations are forbidden', { status: 403 });
  }
  const response = await resolve(event);
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  response.headers.set('Cache-Control', 'no-store');
  return response;
};
