/**
 * @fileoverview AbortController-protected API client for /api/aqi, /api/plan, and /api/chat.
 */

/** @type {Record<'aqi' | 'plan' | 'chat', AbortController | null>} */
const CONTROLLERS = {
  aqi: null,
  plan: null,
  chat: null
};

/**
 * Abort any in-flight request for the given channel and return a fresh AbortSignal.
 * @param {'aqi' | 'plan' | 'chat'} channel
 * @returns {AbortSignal}
 */
function startRequestSignal(channel) {
  if (CONTROLLERS[channel]) {
    CONTROLLERS[channel].abort();
  }
  const controller = new AbortController();
  CONTROLLERS[channel] = controller;
  return controller.signal;
}

/**
 * Build and throw an Error annotated with HTTP status and server error code.
 * @param {Response} res
 * @param {Record<string, any> | null} data
 * @returns {never}
 */
function throwApiError(res, data) {
  const errObj = data && typeof data.error === 'object' ? data.error : null;
  const msg = (errObj && typeof errObj.message === 'string' && errObj.message) || `Request failed (${res.status})`;
  /** @type {Error & { status?: number, code?: string | null }} */
  const err = new Error(msg);
  err.status = res.status;
  err.code = errObj && typeof errObj.code === 'string' ? errObj.code : null;
  throw err;
}

/**
 * Parse a fetch Response as JSON, enforcing ok status and object payload shape.
 * @param {Response} res
 * @returns {Promise<Record<string, unknown>>}
 */
async function parseJsonResponse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    if (res.ok) {
      throw new Error('Unexpected non-JSON response from server');
    }
  }
  if (!res.ok) {
    throwApiError(res, data);
  }
  if (!data || typeof data !== 'object') {
    throw new Error('Empty JSON payload from server');
  }
  return data;
}

/**
 * Return true when an error represents an aborted fetch request.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isAbortError(err) {
  return Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError');
}

/**
 * Fetch GET /api/aqi with automatic cancellation of stale in-flight queries.
 * @param {Record<string, unknown>} query
 * @returns {Promise<Record<string, unknown>>}
 */
export async function fetchAqiSnapshot(query) {
  const signal = startRequestSignal('aqi');
  const params = new URLSearchParams();
  if (query.city) {
    params.set('city', String(query.city));
  } else if (Number.isFinite(query.lat) && Number.isFinite(query.lon)) {
    params.set('lat', String(query.lat));
    params.set('lon', String(query.lon));
  } else if (query.preset) {
    params.set('preset', String(query.preset));
  }
  const calValue = Number(query.calibratedAqi);
  if (query.calibratedAqi !== null && query.calibratedAqi !== '' && Number.isFinite(calValue) && calValue >= 1) {
    params.set('calibratedAqi', String(Math.round(calValue)));
  }
  params.set('lang', query.lang === 'hi' ? 'hi' : 'en');

  const res = await fetch(`/api/aqi?${params.toString()}`, { signal });
  return parseJsonResponse(res);
}

/**
 * Request POST /api/plan with automatic cancellation of stale debounced requests.
 * @param {Record<string, unknown>} payload
 * @returns {Promise<Record<string, unknown>>}
 */
export async function fetchActionPlan(payload) {
  const signal = startRequestSignal('plan');
  const res = await fetch('/api/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  });
  return parseJsonResponse(res);
}

/**
 * Request POST /api/chat for Ask VayuMitra copilot replies.
 * @param {Record<string, unknown>} payload
 * @returns {Promise<Record<string, unknown>>}
 */
export async function postChatMessage(payload) {
  const signal = startRequestSignal('chat');
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  });
  return parseJsonResponse(res);
}
