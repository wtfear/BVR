import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type {
  AdminZone,
  AdminZonesResponse,
  RadiusZoneGeojson,
  ZoneCreateBody,
  ZonePatchBody,
} from '../../api/types';
import { EmptyState, ErrorBanner, SkeletonCard } from '../../components/ui/StatePrimitives';
import { AdminSectionCard, PendingEndpointNotice } from './AdminUi';
import {
  extractAdminError,
  formatInr,
  formatIstDateTime,
  isPendingEndpointError,
} from './adminUtils';

// Nalgonda Town Center (Shivaji Statue): 17.0575° N, 79.2684° E
// BD-51: zones are data, never code. A new zone starts at the smallest radius the API accepts
// (packages/contracts/src/zone.ts: 100 m to 25 km); the Admin sets the real one.
const NEW_ZONE_MIN_M = 100;
const DEFAULT_LAT = 17.0575;
const DEFAULT_LNG = 79.2684;

const REFERENCE_LANDMARKS: ReadonlyArray<{
  name: string;
  lat: number;
  lng: number;
  dx: number;
  dy: number;
  anchor?: 'start' | 'end';
}> = [
  { name: 'Shivaji Statue', lat: 17.0575, lng: 79.2684, dx: 6, dy: -5, anchor: 'start' },
  { name: 'Clock Tower', lat: 17.0542, lng: 79.2667, dx: -6, dy: 9, anchor: 'end' },
  { name: 'NG College', lat: 17.0648, lng: 79.2591, dx: 6, dy: 3, anchor: 'start' },
  { name: 'RTC Bus Stand', lat: 17.0504, lng: 79.2715, dx: 6, dy: 9, anchor: 'start' },
];

// Approx meters per degree near 17° N
const METERS_PER_DEG_LAT = 110_600;
const METERS_PER_DEG_LNG = 106_200;

function extractRadiusGeo(geojson: unknown): { lat: number; lng: number; radius_m: number } {
  const obj =
    geojson && typeof geojson === 'object' ? (geojson as Record<string, unknown>) : {};
  const geom =
    obj['geometry'] && typeof obj['geometry'] === 'object'
      ? (obj['geometry'] as Record<string, unknown>)
      : {};
  const props =
    obj['properties'] && typeof obj['properties'] === 'object'
      ? (obj['properties'] as Record<string, unknown>)
      : {};
  const coords = Array.isArray(geom['coordinates']) ? geom['coordinates'] : [];
  const lng = typeof coords[0] === 'number' ? coords[0] : DEFAULT_LNG;
  const lat = typeof coords[1] === 'number' ? coords[1] : DEFAULT_LAT;
  const radius_m = typeof props['radius_m'] === 'number' ? props['radius_m'] : 0; // missing: draw nothing
  return { lat, lng, radius_m };
}

export function AdminZonesPage() {
  const [zones, setZones] = useState<AdminZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingNotice, setPendingNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedId, setSelectedId] = useState<string | 'NEW'>('NEW');
  const [mapHalfSpanM, setMapHalfSpanM] = useState(10_000);

  // Zone form fields
  const [name, setName] = useState('New Nalgonda Radius Zone');
  const [lat, setLat] = useState(DEFAULT_LAT);
  const [lng, setLng] = useState(DEFAULT_LNG);
  const [radiusM, setRadiusM] = useState(NEW_ZONE_MIN_M);
  const [feeInr, setFeeInr] = useState('25');
  const [movInr, setMovInr] = useState('149');
  const [hasFreeThreshold, setHasFreeThreshold] = useState(true);
  const [freeThresholdInr, setFreeThresholdInr] = useState('399');
  const [estMin, setEstMin] = useState(35);
  const [allowManualVerify, setAllowManualVerify] = useState(true);
  const [isActive, setIsActive] = useState(true);

  const populateForm = useCallback((zone: AdminZone | 'NEW') => {
    if (zone === 'NEW') {
      setSelectedId('NEW');
      setName('New Nalgonda Radius Zone');
      setLat(DEFAULT_LAT);
      setLng(DEFAULT_LNG);
      setRadiusM(NEW_ZONE_MIN_M);
      setFeeInr('25');
      setMovInr('149');
      setHasFreeThreshold(true);
      setFreeThresholdInr('399');
      setEstMin(35);
      setAllowManualVerify(true);
      setIsActive(true);
      return;
    }
    const geo = extractRadiusGeo(zone.geojson);
    setSelectedId(zone.id);
    setName(zone.name);
    setLat(Number(geo.lat.toFixed(6)));
    setLng(Number(geo.lng.toFixed(6)));
    setRadiusM(geo.radius_m);
    setFeeInr(String(zone.delivery_fee_paise / 100));
    setMovInr(String(zone.min_order_value_paise / 100));
    setHasFreeThreshold(zone.free_delivery_above_paise !== null);
    setFreeThresholdInr(
      zone.free_delivery_above_paise !== null
        ? String(zone.free_delivery_above_paise / 100)
        : '399',
    );
    setEstMin(zone.est_delivery_min);
    setAllowManualVerify(zone.allow_manual_verify);
    setIsActive(zone.is_active);
  }, []);

  const loadZones = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setPendingNotice(false);
    try {
      const res = await apiClient.get<AdminZonesResponse>('/admin/zones', {
        staffAuth: true,
      });
      setZones(res.zones);
      const firstZone = res.zones[0];
      if (firstZone && selectedId === 'NEW') {
        populateForm(firstZone);
      }
    } catch (err) {
      if (isPendingEndpointError(err)) {
        setPendingNotice(true);
      } else {
        setErrorMsg(extractAdminError(err).message);
      }
    } finally {
      setLoading(false);
    }
  }, [populateForm, selectedId]);

  useEffect(() => {
    void loadZones();
  }, [loadZones]);

  const handleSaveZone = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);

    if (lng < 68 || lng > 98 || lat < 6 || lat > 38) {
      setErrorMsg('Coordinates must fall inside India bounds (lng 68..98, lat 6..38).');
      return;
    }
    if (!Number.isInteger(radiusM) || radiusM < 100 || radiusM > 25_000) {
      setErrorMsg('Radius must be an integer between 100m and 25,000m.');
      return;
    }

    const feePaise = Math.max(0, Math.round(Number(feeInr || '0') * 100));
    const movPaise = Math.min(500_000, Math.max(0, Math.round(Number(movInr || '0') * 100)));
    const freePaise = hasFreeThreshold
      ? Math.min(500_000, Math.max(0, Math.round(Number(freeThresholdInr || '0') * 100)))
      : null;

    const geojson: RadiusZoneGeojson = {
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [Number(lng.toFixed(6)), Number(lat.toFixed(6))],
      },
      properties: { radius_m: radiusM },
    };

    const body: ZoneCreateBody = {
      name: name.trim(),
      zone_type: 'RADIUS',
      geojson,
      delivery_fee_paise: feePaise,
      min_order_value_paise: movPaise,
      free_delivery_above_paise: freePaise,
      est_delivery_min: Math.min(180, Math.max(1, Math.trunc(estMin))),
      allow_manual_verify: allowManualVerify,
      is_active: isActive,
    };

    setBusy(true);
    try {
      if (selectedId === 'NEW') {
        const created = await apiClient.post<AdminZone>('/admin/zones', body, {
          staffAuth: true,
        });
        setNoticeMsg(`Created radius zone "${body.name}" (${radiusM} m).`);
        await loadZones();
        if (created?.id) setSelectedId(created.id);
      } else {
        const patch: ZonePatchBody = body;
        await apiClient.patch(`/admin/zones/${encodeURIComponent(selectedId)}`, patch, {
          staffAuth: true,
        });
        setNoticeMsg(`Updated radius zone "${body.name}" (${radiusM} m).`);
        await loadZones();
      }
    } catch (err) {
      setErrorMsg(extractAdminError(err).message);
    } finally {
      setBusy(false);
    }
  };

  // Pure-SVG Equirectangular Plot around Nalgonda Town Center (400x400 viewport)
  const SVG_SIZE = 400;
  const projectPoint = (pLat: number, pLng: number) => {
    const dxMeters = (pLng - DEFAULT_LNG) * METERS_PER_DEG_LNG;
    const dyMeters = (pLat - DEFAULT_LAT) * METERS_PER_DEG_LAT;
    const x = SVG_SIZE / 2 + (dxMeters / mapHalfSpanM) * (SVG_SIZE / 2);
    const y = SVG_SIZE / 2 - (dyMeters / mapHalfSpanM) * (SVG_SIZE / 2);
    return { x, y };
  };

  const metersToSvgRadius = (m: number) => (m / mapHalfSpanM) * (SVG_SIZE / 2);

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * SVG_SIZE;
    const py = ((e.clientY - rect.top) / rect.height) * SVG_SIZE;
    const dxMeters = ((px - SVG_SIZE / 2) / (SVG_SIZE / 2)) * mapHalfSpanM;
    const dyMeters = ((SVG_SIZE / 2 - py) / (SVG_SIZE / 2)) * mapHalfSpanM;
    setLng(Number((DEFAULT_LNG + dxMeters / METERS_PER_DEG_LNG).toFixed(6)));
    setLat(Number((DEFAULT_LAT + dyMeters / METERS_PER_DEG_LAT).toFixed(6)));
  };

  if (loading && zones.length === 0 && !pendingNotice) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={5} />
      </div>
    );
  }

  const draftPos = projectPoint(lat, lng);

  return (
    <div className="space-y-4">
      {pendingNotice ? <PendingEndpointNotice endpoint="GET /api/admin/zones (A-6)" /> : null}
      {errorMsg ? <ErrorBanner message={errorMsg} /> : null}
      {noticeMsg ? (
        <div
          role="status"
          className="rounded-[10px] border border-veg-green/45 bg-prepaid-soft px-4 py-2.5 text-xs font-bold text-prepaid-green"
        >
          {noticeMsg}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Interactive Pure-SVG Nalgonda Radius Map + Zone Selector */}
        <div className="xl:col-span-6 space-y-4">
          <AdminSectionCard
            title="Nalgonda Circular Radius Visualizer"
            subtitle="Strictly RADIUS zones (center [lng, lat] + radius_m 100–25,000m · zero polygon bloat). Click map to place center."
            right={
              <div className="flex items-center gap-1.5 text-xs">
                {[5000, 10000, 25000].map((span) => (
                  <button
                    key={span}
                    type="button"
                    onClick={() => setMapHalfSpanM(span)}
                    className={`rounded px-2.5 py-1 font-bold tabular-nums ${
                      mapHalfSpanM === span
                        ? 'bg-dark-espresso text-champagne-gold'
                        : 'border border-antique-gold/40 bg-crisp-white text-dark-espresso'
                    }`}
                  >
                    ±{span / 1000}km
                  </button>
                ))}
              </div>
            }
          >
            <div className="overflow-hidden rounded-lg border border-antique-gold/50 bg-[#F4ECE0]">
              <svg
                viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
                onClick={handleSvgClick}
                className="block w-full max-w-[460px] mx-auto cursor-crosshair select-none"
                role="img"
                aria-label="Nalgonda circular radius zone editor"
              >
                {/* Grid lines */}
                {[100, 200, 300].map((pos) => (
                  <g key={pos} stroke="#C49C57" strokeOpacity="0.25" strokeWidth="1">
                    <line x1={pos} y1={0} x2={pos} y2={SVG_SIZE} />
                    <line x1={0} y1={pos} x2={SVG_SIZE} y2={pos} />
                  </g>
                ))}

                {/* Reference 2km / 5km / 8km rings around Shivaji Statue */}
                {[2000, 5000, 8000].map((ringM) => (
                  <g key={ringM}>
                    <circle
                      cx={SVG_SIZE / 2}
                      cy={SVG_SIZE / 2}
                      r={metersToSvgRadius(ringM)}
                      fill="none"
                      stroke="#8F641D"
                      strokeDasharray="4 4"
                      strokeOpacity="0.4"
                    />
                    <text
                      x={SVG_SIZE / 2 + 4}
                      y={SVG_SIZE / 2 - metersToSvgRadius(ringM) + 12}
                      fontSize="9"
                      fill="#544433"
                    >
                      {ringM / 1000} km
                    </text>
                  </g>
                ))}

                {/* Saved zones */}
                {zones.map((z) => {
                  const g = extractRadiusGeo(z.geojson);
                  const pt = projectPoint(g.lat, g.lng);
                  const isSel = z.id === selectedId;
                  return (
                    <g key={z.id}>
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={metersToSvgRadius(g.radius_m)}
                        fill={z.is_active ? '#16823B' : '#544433'}
                        fillOpacity={isSel ? 0.14 : 0.08}
                        stroke={z.is_active ? '#16823B' : '#544433'}
                        strokeWidth={isSel ? 1.5 : 1}
                        strokeOpacity={0.5}
                      />
                    </g>
                  );
                })}

                {/* Active draft radius circle */}
                <circle
                  cx={draftPos.x}
                  cy={draftPos.y}
                  r={metersToSvgRadius(radiusM)}
                  fill="#CA6302"
                  fillOpacity="0.18"
                  stroke="#643100"
                  strokeWidth="2.2"
                />
                <circle cx={draftPos.x} cy={draftPos.y} r="5.5" fill="#643100" stroke="#FBF4E9" strokeWidth="1.5" />

                {/* Landmarks */}
                {REFERENCE_LANDMARKS.map((lm) => {
                  const p = projectPoint(lm.lat, lm.lng);
                  return (
                    <g key={lm.name}>
                      <circle cx={p.x} cy={p.y} r="3" fill="#302314" />
                      <text
                        x={p.x + lm.dx}
                        y={p.y + lm.dy}
                        textAnchor={lm.anchor ?? 'start'}
                        fontSize="9.5"
                        fontWeight="bold"
                        fill="#302314"
                      >
                        {lm.name}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-ink tabular-nums">
              <span>
                Center: {lat.toFixed(5)}° N, {lng.toFixed(5)}° E
              </span>
              <span className="font-bold text-burnt-brown">
                Radius: {(radiusM / 1000).toFixed(2)} km ({radiusM} m)
              </span>
            </div>
          </AdminSectionCard>

          <AdminSectionCard
            title={`Configured Zones (${zones.length})`}
            right={
              <button
                type="button"
                onClick={() => populateForm('NEW')}
                className="min-h-9 rounded-lg bg-burnt-brown px-3 text-xs font-bold text-royal-ivory"
              >
                + New Radius Zone
              </button>
            }
          >
            {zones.length === 0 ? (
              <EmptyState title="No delivery zones loaded" description="Create your first Nalgonda radius zone on the right." />
            ) : (
              <div className="space-y-2">
                {zones.map((z) => {
                  const g = extractRadiusGeo(z.geojson);
                  const sel = z.id === selectedId;
                  return (
                    <button
                      key={z.id}
                      type="button"
                      onClick={() => populateForm(z)}
                      className={`w-full rounded-lg border p-3 text-left text-xs transition-colors ${
                        sel
                          ? 'border-burnt-brown bg-soft-cream ring-1 ring-burnt-brown'
                          : 'border-antique-gold/30 bg-warm-ivory/40 hover:bg-soft-cream/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-dark-espresso">{z.name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                            z.is_active
                              ? 'bg-prepaid-soft text-prepaid-green'
                              : 'bg-danger-soft text-non-veg-red'
                          }`}
                        >
                          {z.is_active ? 'ACTIVE' : 'INACTIVE'}
                        </span>
                      </div>
                      <p className="m-0 mt-1 text-muted-ink tabular-nums">
                        Radius {(g.radius_m / 1000).toFixed(2)} km · MOV{' '}
                        {formatInr(z.min_order_value_paise)} · Fee{' '}
                        {formatInr(z.delivery_fee_paise)} · Free ≥{' '}
                        {z.free_delivery_above_paise !== null
                          ? formatInr(z.free_delivery_above_paise)
                          : 'None'}{' '}
                        · ETA {z.est_delivery_min}m
                      </p>
                      <p className="m-0 mt-0.5 text-[10px] text-muted-ink tabular-nums">
                        Updated {formatIstDateTime(z.updated_at)}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </AdminSectionCard>
        </div>

        {/* Zone Rule Editor */}
        <div className="xl:col-span-6">
          <AdminSectionCard
            title={selectedId === 'NEW' ? 'Create Radius Zone (#65)' : 'Edit Radius Zone (#66)'}
            subtitle="Zone pricing is snapshotted onto Checkout Sessions at order creation."
          >
            <form onSubmit={(e) => void handleSaveZone(e)} className="space-y-4 text-xs">
              <label className="block font-bold">
                Zone Name
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-antique-gold/50 px-3 py-2 text-sm"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block font-bold">
                  Center Lat (6..38)
                  <input
                    type="number"
                    step="0.000001"
                    min={6}
                    max={38}
                    value={lat}
                    onChange={(e) => setLat(Number(e.target.value) || DEFAULT_LAT)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                  />
                </label>
                <label className="block font-bold">
                  Center Lng (68..98)
                  <input
                    type="number"
                    step="0.000001"
                    min={68}
                    max={98}
                    value={lng}
                    onChange={(e) => setLng(Number(e.target.value) || DEFAULT_LNG)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                  />
                </label>
                <label className="block font-bold">
                  Radius (100–25,000 m)
                  <input
                    type="number"
                    min={100}
                    max={25000}
                    step={50}
                    value={radiusM}
                    onChange={(e) => setRadiusM(Math.trunc(Number(e.target.value) || 100))}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                  />
                </label>
              </div>

              <label className="block font-bold">
                Radius Slider ({radiusM} m)
                <input
                  type="range"
                  min={100}
                  max={25000}
                  step={100}
                  value={radiusM}
                  onChange={(e) => setRadiusM(Number(e.target.value))}
                  className="mt-1 w-full accent-burnt-brown"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block font-bold">
                  Delivery Fee (₹)
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={feeInr}
                    onChange={(e) => setFeeInr(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                  />
                </label>
                <label className="block font-bold">
                  Minimum Order Value (₹)
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    step="1"
                    value={movInr}
                    onChange={(e) => setMovInr(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                  />
                </label>
                <label className="block font-bold">
                  Est. Delivery Time (min)
                  <input
                    type="number"
                    min={1}
                    max={180}
                    value={estMin}
                    onChange={(e) => setEstMin(Number(e.target.value) || 35)}
                    className="mt-1 w-full rounded-lg border border-antique-gold/50 px-2.5 py-2 tabular-nums"
                  />
                </label>
              </div>

              <div className="rounded-lg border border-antique-gold/30 bg-warm-ivory/60 p-3 space-y-2">
                <label className="inline-flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={hasFreeThreshold}
                    onChange={(e) => setHasFreeThreshold(e.target.checked)}
                  />
                  <span>Enable Free Delivery Threshold (unchecked = null, always charge fee)</span>
                </label>
                {hasFreeThreshold ? (
                  <label className="block font-bold">
                    Free Delivery Above (₹)
                    <input
                      type="number"
                      min={0}
                      max={5000}
                      value={freeThresholdInr}
                      onChange={(e) => setFreeThresholdInr(e.target.value)}
                      className="mt-1 w-40 rounded-lg border border-antique-gold/50 bg-crisp-white px-2.5 py-1.5 tabular-nums"
                    />
                  </label>
                ) : null}
              </div>

              <div className="flex flex-wrap gap-5">
                <label className="inline-flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={allowManualVerify}
                    onChange={(e) => setAllowManualVerify(e.target.checked)}
                  />
                  <span>Allow Counter Manual Address Verification</span>
                </label>
                <label className="inline-flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                  />
                  <span>Zone Active</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="min-h-11 rounded-lg bg-burnt-brown px-5 py-2.5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover disabled:opacity-60"
              >
                {busy
                  ? 'Saving Zone…'
                  : selectedId === 'NEW'
                    ? 'Create Zone (#65)'
                    : 'Save Zone Rules (#66)'}
              </button>
            </form>
          </AdminSectionCard>
        </div>
      </div>
    </div>
  );
}
