// BD-138 f (owner, 19 Dec 2026): read a map pin from a pasted Google Maps link, in the browser only.
// Only Google hosts are trusted; a short maps.app.goo.gl link would need the server to follow it, so it is
// answered with SHORT_LINK (the customer can use "Use my location" or paste the long link instead).

export type MapLinkResult = { ok: true; lat: number; lng: number } | { ok: false; reason: 'SHORT_LINK' | 'NO_PIN' };

const MAX_LENGTH = 2048;
const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const PAIR = new RegExp(String.raw`^\s*${NUM}\s*,\s*${NUM}\s*$`);
const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl']);

function isGoogleHost(host: string): boolean {
  // google.com, google.co.in, maps.google.com …: the registrable part must be google.<tld> or google.co.<cc>
  return /^(?:[a-z0-9-]+\.)*google\.(?:com|co\.in|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$/.test(host);
}

function pin(latText: string | undefined, lngText: string | undefined): MapLinkResult | null {
  if (latText === undefined || lngText === undefined) return null;
  const lat = Number(latText);
  const lng = Number(lngText);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { ok: true, lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
}

function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null; // a broken % code
  }
}

function fromPair(text: string | null): MapLinkResult | null {
  const m = text === null ? null : PAIR.exec(text);
  return m ? pin(m[1], m[2]) : null;
}

export function pinFromMapLink(input: string): MapLinkResult {
  const none: MapLinkResult = { ok: false, reason: 'NO_PIN' };
  if (input.length === 0 || input.length > MAX_LENGTH) return none;
  const plain = fromPair(input);
  if (plain) return plain;

  const geo = /^\s*geo:([^?\s]+)/i.exec(input);
  if (geo) return fromPair(decoded(geo[1] ?? '')) ?? none;

  const found = /https?:\/\/\S+/i.exec(input); // a link shared with words around it
  if (!found) return none;
  let url: URL;
  try {
    url = new URL(found[0]);
  } catch {
    return none;
  }
  const host = url.hostname.toLowerCase();
  if (SHORT_HOSTS.has(host)) return { ok: false, reason: 'SHORT_LINK' };
  if (!isGoogleHost(host)) return none;

  const path = decoded(url.pathname);
  if (path === null) return none;
  // the place marker first (!3d<lat>!4d<lng>), then the query, then the map centre (@lat,lng)
  const marker = /!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/.exec(path + url.search);
  const fromMarker = marker ? pin(marker[1], marker[2]) : null;
  if (fromMarker) return fromMarker;
  for (const key of ['query', 'q', 'll', 'destination']) {
    const p = fromPair(url.searchParams.get(key));
    if (p) return p;
  }
  const centre = /@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/.exec(path);
  return (centre ? pin(centre[1], centre[2]) : null) ?? none;
}
