/**
 * @fileoverview Tiered Air Quality & Planetary Boundary Layer service combining
 * Open-Meteo Tier 0 forecasts with optional WAQI, CPCB data.gov.in, and
 * NASA FIRMS telemetry under strict caching, coalescing, and stale fallbacks.
 */

import {
  IST_OFFSET_MS,
  SCENARIO_PRESETS,
  buildAirQualitySnapshot,
  computeNaqi,
  formatVentilationGuidance
} from '../lib/aqi.js';
import {
  EMPTY_FIRE_ALERT,
  fetchOptionalTiers,
  fetchTier0,
  geocodeCity,
  reconcileOptionalMeta
} from './aqProviders.js';
import { createRequestCoalescer, createTtlCache } from './cache.js';

const FRESH_TTL_MS = 5 * 60 * 1000;
const STALE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Pick closest curated preset ID based on coordinates.
 * @param {number | undefined} lat
 * @param {number | undefined} lon
 * @returns {'delhi-severe' | 'igp-very-poor' | 'coastal-moderate'}
 */
function pickClosestPresetId(lat, lon) {
  if (typeof lat !== 'number' || typeof lon !== 'number') {
    return 'delhi-severe';
  }
  if (lat < 22) {
    return 'coastal-moderate';
  }
  if (lon > 81.5 || lat < 27) {
    return 'igp-very-poor';
  }
  return 'delhi-severe';
}

/**
 * Compute integer IST hour (0..23) from UTC epoch milliseconds.
 * @param {number} epochMs
 * @returns {number}
 */
function getCurrentIstHour(epochMs) {
  return new Date(epochMs + IST_OFFSET_MS).getUTCHours();
}

/**
 * Enrich ventilationWindow and peakSmogWindow with NAQI and bilingual guidance.
 * @param {Record<string, any>} snapshot
 * @returns {{ ventilationWindow: Record<string, unknown>, peakSmogWindow: Record<string, unknown> }}
 */
function enrichWindows(snapshot) {
  const vw = snapshot.ventilationWindow;
  const psw = snapshot.peakSmogWindow;
  const avgNaqi = computeNaqi({ pm25: Number(vw.avgPm25) }).naqi;
  const maxNaqi = computeNaqi({ pm25: Number(psw.maxPm25) }).naqi;

  return {
    ventilationWindow: {
      ...vw,
      avgNaqi,
      guidanceEn: formatVentilationGuidance(vw, 'en'),
      guidanceHi: formatVentilationGuidance(vw, 'hi')
    },
    peakSmogWindow: { ...psw, maxNaqi }
  };
}

/**
 * Select hourly or clock-anchored series args for snapshot construction.
 * @param {Record<string, unknown>} payload
 * @param {number} epochMs
 * @returns {Record<string, unknown>}
 */
function buildSnapshotSeriesArgs(payload, epochMs) {
  if (payload.hourly48h) {
    return { hourly48h: payload.hourly48h };
  }
  if (payload.hourly24h) {
    return { hourly24h: payload.hourly24h };
  }
  return { currentHourIst: getCurrentIstHour(epochMs) };
}

/**
 * Assemble normalized API response payload from cached/live payload and query calibration.
 * @param {Record<string, any>} payload
 * @param {Record<string, unknown>} query
 * @param {{ city?: string, lat?: number, lon?: number } | undefined} target
 * @param {number} epochMs
 * @returns {Record<string, any>}
 */
function assembleResponse(payload, query, target, epochMs) {
  const hasUserCal = query.calibratedPm25 !== undefined || query.calibratedAqi !== undefined;
  const calProps = hasUserCal
    ? { calibratedPm25: query.calibratedPm25, calibratedAqi: query.calibratedAqi, calibrationSource: 'user-calibrated' }
    : (payload.stationCal ?? {});
  const snapshot = buildAirQualitySnapshot({
    city: target?.city ?? payload.city,
    lat: target?.lat ?? payload.lat,
    lon: target?.lon ?? payload.lon,
    presetId: payload.presetId,
    source: payload.source,
    ...buildSnapshotSeriesArgs(payload, epochMs),
    yesterday: query.yesterday ?? payload.yesterday ?? null,
    ...calProps
  });

  const windows = enrichWindows(snapshot);
  return {
    location: snapshot.location,
    sourceTier: payload.sourceTier,
    attribution: payload.attribution,
    fetchedAt: payload.fetchedAt,
    stale: payload.stale,
    current: snapshot.current,
    calibration: snapshot.calibration,
    ventilationWindow: windows.ventilationWindow,
    peakSmogWindow: windows.peakSmogWindow,
    tomorrowWindow: snapshot.tomorrowWindow,
    whatChangedToday: snapshot.whatChangedToday,
    hourly24h: snapshot.hourly24h,
    regionalContext: payload.regionalContext
  };
}

/**
 * Resolve a preset entry safely via Object.hasOwn to prevent prototype-key collisions.
 * @param {unknown} rawPresetId
 * @returns {typeof SCENARIO_PRESETS['delhi-severe']}
 */
function resolvePresetSpec(rawPresetId) {
  if (typeof rawPresetId === 'string' && Object.hasOwn(SCENARIO_PRESETS, rawPresetId)) {
    return Reflect.get(SCENARIO_PRESETS, rawPresetId);
  }
  return SCENARIO_PRESETS['delhi-severe'];
}

/**
 * Build a preset or fallback-preset payload object.
 * @param {unknown} presetId
 * @param {number} epochMs
 * @param {Record<string, unknown>} [overrides]
 * @returns {Record<string, unknown>}
 */
function buildPresetPayload(presetId, epochMs, overrides = {}) {
  const preset = resolvePresetSpec(presetId);
  return {
    city: overrides.city ?? preset.city,
    lat: overrides.lat ?? preset.lat,
    lon: overrides.lon ?? preset.lon,
    presetId: preset.id,
    source: overrides.source ?? 'preset',
    sourceTier: overrides.sourceTier ?? 'preset',
    attribution: overrides.attribution ?? [{ name: 'VayuMitra Winter Smog Preset', url: 'https://cpcb.nic.in' }],
    fetchedAt: new Date(epochMs).toISOString(),
    stale: Boolean(overrides.stale),
    stationCal: {},
    regionalContext: { stationName: null, stationPm25UgM3: null, stationSource: null, fireAlert: { ...EMPTY_FIRE_ALERT } }
  };
}

/**
 * Resolve lat/lon target from explicit coordinate params or geocoded city name.
 * @param {{
 *   cache: ReturnType<typeof createTtlCache>,
 *   coalescer: ReturnType<typeof createRequestCoalescer>,
 *   fetchImpl: typeof globalThis.fetch,
 *   envSecrets: readonly string[],
 *   query: Record<string, unknown>
 * }} ctx
 * @returns {Promise<{ city: string, lat: number, lon: number, cpcbCity: string | null } | null>}
 */
async function resolveTargetCoordinates({ cache, coalescer, fetchImpl, envSecrets, query }) {
  if (typeof query.lat === 'number' && typeof query.lon === 'number') {
    const cityLabel = typeof query.city === 'string' && query.city
      ? query.city
      : `${query.lat.toFixed(2)}, ${query.lon.toFixed(2)}`;
    return {
      city: cityLabel,
      lat: query.lat,
      lon: query.lon,
      cpcbCity: null
    };
  }
  if (typeof query.city === 'string' && query.city) {
    const geo = await geocodeCity({ cache, coalescer, fetchImpl, envSecrets, cityName: query.city });
    return geo ? { ...geo, cpcbCity: geo.city.split(',')[0].trim() } : null;
  }
  return null;
}

/**
 * Fetch live Tier 0 + optional tiers with coalescing, caching, and stale/preset fallback.
 * @param {{
 *   fetchImpl: typeof globalThis.fetch,
 *   cache: ReturnType<typeof createTtlCache>,
 *   coalescer: ReturnType<typeof createRequestCoalescer>,
 *   env: Record<string, string | undefined>,
 *   envSecrets: readonly string[],
 *   now: () => number,
 *   target: { city: string, lat: number, lon: number, cpcbCity: string | null },
 *   query: Record<string, unknown>,
 *   cacheKey: string
 * }} ctx
 * @returns {Promise<Record<string, any>>}
 */
async function fetchLiveWithFallback(ctx) {
  const { fetchImpl, cache, coalescer, env, envSecrets, now, target, query, cacheKey } = ctx;
  try {
    const livePayload = await coalescer.run(cacheKey, async () => {
      const [tier0, optional] = await Promise.all([
        fetchTier0({ fetchImpl, envSecrets, lat: target.lat, lon: target.lon, epochMs: now() }),
        fetchOptionalTiers({
          fetchImpl, cache, env, envSecrets, lat: target.lat, lon: target.lon, cityName: target.city, filterCity: target.cpcbCity
        })
      ]);
      const payload = {
        hourly48h: tier0.hourly48h,
        yesterday: tier0.yesterday,
        lat: target.lat,
        lon: target.lon,
        presetId: null,
        source: 'open-meteo',
        fetchedAt: new Date(now()).toISOString(),
        stale: false,
        ...reconcileOptionalMeta(optional)
      };
      cache.set(`stale:${cacheKey}`, payload, STALE_TTL_MS);
      cache.set(cacheKey, payload, FRESH_TTL_MS);
      return payload;
    });
    return assembleResponse(livePayload, query, target, now());
  } catch (err) {
    console.warn('Live AQI fetch failed; degrading to stale/preset fallback:', err instanceof Error ? err.message : String(err));
    const stalePayload = /** @type {Record<string, unknown> | undefined} */ (cache.get(`stale:${cacheKey}`));
    if (stalePayload) {
      return assembleResponse({ ...stalePayload, stale: true }, query, target, now());
    }
    const presetPayload = buildPresetPayload(pickClosestPresetId(target.lat, target.lon), now(), {
      city: target.city,
      lat: target.lat,
      lon: target.lon,
      source: 'fallback-preset',
      sourceTier: 'fallback-preset',
      stale: true
    });
    return assembleResponse(presetPayload, query, target, now());
  }
}

/**
 * Create the Air Quality Service with Tier 0 live fetches, parallel optional Tier 1/2 upgrades,
 * caching, request coalescing, and resilient stale/preset fallbacks.
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   cache?: ReturnType<typeof createTtlCache>,
 *   env?: Record<string, string | undefined>,
 *   now?: () => number
 * }} [deps]
 * @returns {{ getAirQuality: (query?: Record<string, unknown>) => Promise<Record<string, any>> }}
 */
export function createAirQualityService(deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const cache = deps.cache ?? createTtlCache();
  const coalescer = createRequestCoalescer();
  const env = deps.env ?? process.env;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const envSecrets = [env.WAQI_API_KEY, env.DATA_GOV_IN_API_KEY, env.NASA_FIRMS_MAP_KEY].filter(
    /** @type {(v: string | undefined) => v is string} */ ((v) => Boolean(v))
  );

  /**
   * Fetch or assemble air quality snapshot for a preset, city name, or lat/lon query.
   * @param {Record<string, unknown>} [query]
   * @returns {Promise<Record<string, any>>}
   */
  async function getAirQuality(query = {}) {
    if (query.lat === undefined && !query.city) {
      return assembleResponse(buildPresetPayload(query.preset ?? 'delhi-severe', now()), query, undefined, now());
    }
    const target = await resolveTargetCoordinates({ cache, coalescer, fetchImpl, envSecrets, query });
    if (!target) {
      /** @type {Error & { statusCode?: number, code?: string }} */
      const err = new Error('City not found');
      err.statusCode = 404;
      err.code = 'CITY_NOT_FOUND';
      throw err;
    }
    const cpcbCityKey = target.cpcbCity ? target.cpcbCity.toLowerCase() : 'geo';
    const cacheKey = `aqi:${target.lat.toFixed(2)}:${target.lon.toFixed(2)}:${cpcbCityKey}`;
    const cachedFresh = /** @type {Record<string, unknown> | undefined} */ (cache.get(cacheKey));
    return cachedFresh
      ? assembleResponse(cachedFresh, query, target, now())
      : fetchLiveWithFallback({ fetchImpl, cache, coalescer, env, envSecrets, now, target, query, cacheKey });
  }

  return { getAirQuality };
}
