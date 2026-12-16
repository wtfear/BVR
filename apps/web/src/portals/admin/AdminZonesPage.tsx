// Delivery area: a circle around a place you know, how far you deliver, and what it costs (#65, #66; BD-51, BD-132).
import { useCallback, useEffect, useState, type FormEvent, type MouseEvent } from 'react';
import { apiClient } from '../../api/client';
import { friendlyError } from '../../api/friendlyError';
import type { AdminZone, AdminZonesResponse, RadiusZoneGeojson, ZoneCreateBody } from '../../api/types';
import { formatInr } from '../../components/staff/format';
import { btn, Check, Done, Field, inputClass, Pill, Section } from '../../components/staff/ui';
import { ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';

/** The map is drawn around Shivaji Statue; dx/dy only place the name next to its dot. */
const PLACES = [
  { name: 'Shivaji Statue', lat: 17.0575, lng: 79.2684, dx: 6, dy: -5, anchor: 'start' },
  { name: 'Clock Tower', lat: 17.0542, lng: 79.2667, dx: -6, dy: 9, anchor: 'end' },
  { name: 'NG College', lat: 17.0648, lng: 79.2591, dx: 6, dy: 3, anchor: 'start' },
  { name: 'RTC Bus Stand', lat: 17.0504, lng: 79.2715, dx: 6, dy: 9, anchor: 'start' },
] as const;
const TOWN = PLACES[0];
// Metres in one degree near 17° north.
const LAT_M = 110_600;
const LNG_M = 106_200;
const SIZE = 400;
/** What the server accepts (packages/contracts/src/zone.ts). */
const MIN_M = 100;
const MAX_M = 25_000;
const km = (m: number) => `${Number((m / 1000).toFixed(2))} km`;

interface Circle { lat: number; lng: number; radius: number }

function circleOf(geojson: unknown): Circle {
  const g = geojson as Partial<RadiusZoneGeojson> | null | undefined;
  const [lng, lat] = Array.isArray(g?.geometry?.coordinates) ? g.geometry.coordinates : [];
  return { lat: typeof lat === 'number' ? lat : TOWN.lat, lng: typeof lng === 'number' ? lng : TOWN.lng, radius: Number(g?.properties?.radius_m) || 0 };
}

const toText = (paise: number | null | undefined) => (paise === null || paise === undefined ? '' : String(paise / 100));

/** A new area copies the prices of the area you already have; with none, the boxes are empty (BD-103: no invented prices). */
function draftOf(zone: AdminZone | null, like?: AdminZone) {
  const from = zone ?? like;
  return {
    name: zone?.name ?? '',
    ...(zone ? circleOf(zone.geojson) : { lat: TOWN.lat, lng: TOWN.lng, radius: 0 }),
    fee: toText(from?.delivery_fee_paise),
    minOrder: toText(from?.min_order_value_paise),
    free: zone ? zone.free_delivery_above_paise !== null : false,
    freeAbove: toText(zone?.free_delivery_above_paise),
    minutes: from ? String(from.est_delivery_min) : '',
    counterCheck: zone?.allow_manual_verify ?? true,
    active: zone?.is_active ?? true,
  };
}

export function AdminZonesPage() {
  const [zones, setZones] = useState<AdminZone[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null); // null = a new area
  const [draft, setDraft] = useState(() => draftOf(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async (openAfter?: string) => {
    try {
      const { zones: list } = await apiClient.get<AdminZonesResponse>('/admin/zones', { staffAuth: true });
      setZones(list);
      const zone = list.find((z) => z.id === openAfter) ?? list[0] ?? null;
      setOpenId(zone?.id ?? null);
      setDraft(draftOf(zone));
      setError(null);
    } catch (err) {
      setError(friendlyError(err).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!zones) return error ? <ErrorBanner message={error} onRetry={() => void load()} /> : <SkeletonCard lines={6} />;

  const set = (part: Partial<typeof draft>) => {
    setDone(null);
    setDraft((d) => ({ ...d, ...part }));
  };
  const open = (zone: AdminZone | null) => {
    setDone(null);
    setError(null);
    setOpenId(zone?.id ?? null);
    setDraft(draftOf(zone, zones[0]));
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(null);
    if (!Number.isInteger(draft.radius) || draft.radius < MIN_M || draft.radius > MAX_M) return setError('Choose a distance from 0.1 km to 25 km.');
    const body: ZoneCreateBody = {
      name: draft.name.trim(),
      zone_type: 'RADIUS',
      geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [Number(draft.lng.toFixed(6)), Number(draft.lat.toFixed(6))] }, properties: { radius_m: draft.radius } },
      delivery_fee_paise: Math.round(Number(draft.fee) * 100),
      min_order_value_paise: Math.round(Number(draft.minOrder) * 100),
      free_delivery_above_paise: draft.free ? Math.round(Number(draft.freeAbove) * 100) : null,
      est_delivery_min: Math.trunc(Number(draft.minutes)),
      allow_manual_verify: draft.counterCheck,
      is_active: draft.active,
    };
    setBusy(true);
    try {
      const res = openId
        ? await apiClient.patch<AdminZone>(`/admin/zones/${openId}`, body, { staffAuth: true })
        : await apiClient.post<AdminZone>('/admin/zones', body, { staffAuth: true });
      await load(openId ?? res?.id);
      setDone(`${body.name} is saved. New orders use it from now on.`);
    } catch (err) {
      setError(friendlyError(err).message);
    } finally {
      setBusy(false);
    }
  };

  // The map zooms out by itself so the whole circle always shows.
  const away = Math.max(Math.abs(draft.lng - TOWN.lng) * LNG_M, Math.abs(draft.lat - TOWN.lat) * LAT_M);
  const half = [2000, 4000, 6000, 10_000, 16_000].find((m) => m >= (draft.radius + away) * 1.05) ?? Math.max(30_000, draft.radius + away);
  const px = (m: number) => (m / half) * (SIZE / 2);
  const at = (lat: number, lng: number) => ({ x: SIZE / 2 + px((lng - TOWN.lng) * LNG_M), y: SIZE / 2 - px((lat - TOWN.lat) * LAT_M) });
  const tapMap = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    set({
      lng: TOWN.lng + (((e.clientX - box.left) / box.width - 0.5) * 2 * half) / LNG_M,
      lat: TOWN.lat + ((0.5 - (e.clientY - box.top) / box.height) * 2 * half) / LAT_M,
    });
  };
  const centre = at(draft.lat, draft.lng);
  const place = PLACES.find((p) => Math.abs(p.lat - draft.lat) < 0.0005 && Math.abs(p.lng - draft.lng) < 0.0005);
  const rupeeBox = { type: 'number', inputMode: 'decimal', min: 0, max: 5000, step: '0.01', required: true, className: inputClass } as const;

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Delivery areas">
        {zones.map((z) => (
          <button key={z.id} type="button" aria-pressed={z.id === openId} onClick={() => open(z)} className={z.id === openId ? btn.primary : btn.secondary}>
            {z.name}, {km(circleOf(z.geojson).radius)}{z.is_active ? '' : ' (off)'}
          </button>
        ))}
        <button type="button" aria-pressed={openId === null} onClick={() => open(null)} className={openId === null ? btn.primary : btn.secondary}>New area</button>
      </div>
      {error ? <ErrorBanner message={error} /> : null}
      {done ? <Done>{done}</Done> : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Section title="Where you deliver" subtitle="Choose the middle, then how far you go.">
          <div role="group" aria-label="Middle of the circle" className="flex flex-wrap gap-2">
            {PLACES.map((p) => (
              <button key={p.name} type="button" aria-pressed={p === place} onClick={() => set({ lat: p.lat, lng: p.lng })} className={p === place ? btn.primary : btn.secondary}>{p.name}</button>
            ))}
          </div>
          <p className="mt-2 text-[13px] text-muted-ink">{place ? `The middle is ${place.name}.` : 'The middle is the place you tapped on the map.'} You can also tap the map.</p>

          <div className="mt-3 grid grid-cols-[minmax(0,1fr)_7rem] items-end gap-3">
            <Field label="How far you deliver">
              <input type="range" min={MIN_M} max={MAX_M} step={100} value={draft.radius} aria-valuetext={km(draft.radius)} onChange={(e) => set({ radius: Number(e.target.value) })} className="mt-1 block h-11 w-full accent-burnt-brown" />
            </Field>
            <Field label="Kilometres">
              <input type="number" inputMode="decimal" step="any" required value={draft.radius / 1000} onChange={(e) => set({ radius: Math.round(Number(e.target.value) * 1000) })} className={`${inputClass} font-bold`} />
            </Field>
          </div>

          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} onClick={tapMap} role="img" aria-label={`Map of Nalgonda. You deliver ${km(draft.radius)} around ${place?.name ?? 'the place you tapped'}.`} className="mx-auto mt-3 block w-full max-w-[460px] cursor-crosshair rounded-lg border border-antique-gold/50 bg-soft-cream select-none">
            {[0.25, 0.5, 0.75, 1].map((part) => (
              <g key={part}>
                <circle cx={SIZE / 2} cy={SIZE / 2} r={(SIZE / 2) * part} fill="none" stroke="#8F641D" strokeDasharray="4 4" strokeOpacity="0.35" />
                <text x={SIZE / 2 + 4} y={SIZE / 2 - (SIZE / 2) * part + 12} fontSize="10" fill="#544433">{km(half * part)}</text>
              </g>
            ))}
            {zones.filter((z) => z.id !== openId && z.is_active).map((z) => {
              const c = circleOf(z.geojson);
              const p = at(c.lat, c.lng);
              return <circle key={z.id} cx={p.x} cy={p.y} r={px(c.radius)} fill="#16823B" fillOpacity="0.08" stroke="#16823B" strokeOpacity="0.5" />;
            })}
            <circle cx={centre.x} cy={centre.y} r={Math.max(0, px(draft.radius))} fill="#CA6302" fillOpacity="0.18" stroke="#643100" strokeWidth="2.2" />
            <circle cx={centre.x} cy={centre.y} r="5.5" fill="#643100" stroke="#FBF4E9" strokeWidth="1.5" />
            {PLACES.map((p) => {
              const dot = at(p.lat, p.lng);
              return (
                <g key={p.name}>
                  <circle cx={dot.x} cy={dot.y} r="3" fill="#302314" />
                  {half <= 6000 || p === TOWN ? <text x={dot.x + p.dx} y={dot.y + p.dy} textAnchor={p.anchor} fontSize="11" fontWeight="bold" fill="#302314">{p.name}</text> : null}
                </g>
              );
            })}
          </svg>
        </Section>

        <Section title="Price and time" right={openId && !draft.active ? <Pill tone="bad">Off</Pill> : undefined}>
          <div className="space-y-3">
            <Field label="Name of this area"><input type="text" required maxLength={80} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="For example: Nalgonda town" className={inputClass} /></Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Delivery charge (₹)"><input {...rupeeBox} value={draft.fee} onChange={(e) => set({ fee: e.target.value })} /></Field>
              <Field label="Smallest order (₹)" hint="0 means no minimum."><input {...rupeeBox} value={draft.minOrder} onChange={(e) => set({ minOrder: e.target.value })} /></Field>
              <Field label="Delivery time (minutes)"><input type="number" inputMode="numeric" min={1} max={180} step={1} required value={draft.minutes} onChange={(e) => set({ minutes: e.target.value })} className={inputClass} /></Field>
            </div>
            <div className="rounded-lg bg-warm-ivory px-3 py-2">
              <Check label="Free delivery for big orders" checked={draft.free} onChange={(free) => set({ free })} />
              {draft.free ? (
                <Field label="Free when the food costs more than (₹)" className="pb-2 sm:max-w-xs"><input {...rupeeBox} value={draft.freeAbove} onChange={(e) => set({ freeAbove: e.target.value })} /></Field>
              ) : (
                <p className="pb-1 text-[13px] text-muted-ink">Every customer pays the delivery charge{draft.fee ? ` of ${formatInr(Math.round(Number(draft.fee) * 100))}` : ''}.</p>
              )}
            </div>
            <div className="flex flex-col">
              <Check label="Ask the Counter when an address is hard to find" checked={draft.counterCheck} onChange={(counterCheck) => set({ counterCheck })} />
              <Check label="Deliver in this area" checked={draft.active} onChange={(active) => set({ active })} />
            </div>
            <button type="submit" disabled={busy} className={`${btn.primary} w-full sm:w-auto`}>{busy ? 'Saving…' : openId ? 'Save area' : 'Add this area'}</button>
          </div>
        </Section>
      </div>
    </form>
  );
}
