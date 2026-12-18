// Where the app lives. It was Chow at chow.adrianlam.com until 18 Dec 2026; that address still
// answers (the iPhone app, Home Assistant and old links use it) and sends page visits here.
export const ORIGIN = 'https://satchel.adrianlam.com';
export const OLD_HOSTS = new Set(['chow.adrianlam.com']);

// The address to put in links made for this request: the new one when the old one was used.
export function siteOrigin(url) { return OLD_HOSTS.has(url.hostname) ? ORIGIN : url.origin; }

// A page visit on the old address -> the same page on the new one. API calls are left alone.
export function moved(request, url) {
  if (!OLD_HOSTS.has(url.hostname) || url.pathname.startsWith('/api/')) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  return Response.redirect(`${ORIGIN}${url.pathname}${url.search}`, 301);
}
