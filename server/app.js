/**
 * @fileoverview Express 5 application factory with Helmet CSP parity matching vercel.json,
 * bounded per-route rate limiters, 16KB JSON payload cap, strict validators, and API routes.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { calculateHouseholdImpact } from '../lib/impact.js';
import { generateDeterministicPlan } from '../lib/recommender.js';
import { validateAqiQuery, validateChatRequest, validatePlanRequest } from '../lib/validation.js';
import { createAirQualityService } from './airQualityService.js';
import { createDistributedRateLimiter, createSlidingRateLimiter } from './cache.js';
import { createGeminiService } from './geminiService.js';
import { redactSecrets } from './httpClient.js';

const DEFAULT_PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

/** @typedef {import('express').Express} ExpressApp */
/** @typedef {import('express').Request} ExpressRequest */
/** @typedef {import('express').Response} ExpressResponse */
/** @typedef {import('express').NextFunction} ExpressNext */
/** @typedef {import('express').RequestHandler} ExpressHandler */

/**
 * Wrap async route handlers so rejected promises always route to global error middleware.
 * @param {(req: ExpressRequest, res: ExpressResponse, next: ExpressNext) => Promise<unknown>} fn
 * @returns {ExpressHandler}
 */
function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Send consistent non-cacheable JSON error envelope.
 * @param {ExpressResponse} res
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @param {number} [retryAfterSec]
 * @returns {void}
 */
function sendError(res, status, code, message, retryAfterSec) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json({
    error: {
      code,
      message,
      ...(retryAfterSec !== undefined ? { retryAfterSec } : {})
    }
  });
}

/**
 * Build rate-limiting Express middleware for a specific limiter bucket.
 * @param {ReturnType<typeof createSlidingRateLimiter> | ReturnType<typeof createDistributedRateLimiter>} limiter
 * @param {string} prefix
 * @returns {ExpressHandler}
 */
function rateLimitMiddleware(limiter, prefix) {
  return asyncHandler(async (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const result = await limiter.consume(`${prefix}:${ip}`);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      sendError(res, 429, 'RATE_LIMITED', 'Too many requests; please retry shortly.', result.retryAfterSec);
      return;
    }
    next();
  });
}

/**
 * Configure security headers matching vercel.json CSP and policies 100%.
 * @param {ExpressApp} app
 * @returns {void}
 */
function applySecurityMiddleware(app) {
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'self'"],
          'style-src': ["'self'"],
          'img-src': ["'self'", 'data:'],
          'connect-src': ["'self'"],
          'font-src': ["'none'"],
          'media-src': ["'none'"],
          'worker-src': ["'none'"],
          'manifest-src': ["'none'"],
          'object-src': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
          'frame-ancestors': ["'none'"],
          'script-src-attr': ["'none'"],
          'style-src-attr': ["'none'"]
        }
      },
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: { maxAge: 63072000, includeSubDomains: true, preload: false }
    })
  );
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    next();
  });
}

/**
 * Check whether an error came from Express JSON body parsing.
 * @param {Record<string, unknown>} obj
 * @returns {boolean}
 */
function isJsonSyntaxError(obj) {
  return obj.type === 'entity.parse.failed' || (obj instanceof SyntaxError && obj.status === 400);
}

/** @type {readonly { match: (err: Record<string, unknown>) => boolean, status: number, code: string, message: string }[]} */
const KNOWN_HTTP_ERRORS = [
  {
    match: (err) => err.code === 'CITY_NOT_FOUND' || err.statusCode === 404,
    status: 404,
    code: 'CITY_NOT_FOUND',
    message: 'City not found. Try a major Indian city or select a preset.'
  },
  {
    match: (err) => err.code === 'GEOCODER_UNAVAILABLE' || err.statusCode === 503,
    status: 503,
    code: 'GEOCODER_UNAVAILABLE',
    message: 'Location lookup temporarily unavailable. Please try a preset or retry.'
  },
  {
    match: (err) => err.type === 'entity.too.large' || err.status === 413,
    status: 413,
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Request payload exceeds 16kb limit'
  },
  {
    match: isJsonSyntaxError,
    status: 400,
    code: 'INVALID_JSON',
    message: 'Malformed JSON payload'
  }
];

/**
 * Handle known structured HTTP error conditions (404 city, 503 geocoder, 413 payload, 400 JSON).
 * @param {unknown} err
 * @param {ExpressResponse} res
 * @returns {boolean}
 */
function handleKnownHttpError(err, res) {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const errRecord = /** @type {Record<string, unknown>} */ (err);
  const mapped = KNOWN_HTTP_ERRORS.find((entry) => entry.match(errRecord));
  if (!mapped) {
    return false;
  }
  sendError(res, mapped.status, mapped.code, mapped.message);
  return true;
}

/**
 * Register global JSON parse, payload-size, and unexpected error handlers.
 * @param {ExpressApp} app
 * @param {readonly string[]} secrets
 * @returns {void}
 */
function applyErrorMiddleware(app, secrets) {
  app.use((/** @type {unknown} */ err, /** @type {ExpressRequest} */ _req, /** @type {ExpressResponse} */ res, /** @type {ExpressNext} */ _next) => {
    if (handleKnownHttpError(err, res)) {
      return;
    }
    const safeMsg = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
    console.error('Unhandled API error:', safeMsg);
    sendError(res, 500, 'INTERNAL_ERROR', 'Unexpected server error');
  });
}

/**
 * Check whether Express should trust X-Forwarded-* headers for known reverse proxies.
 * @param {Record<string, string | undefined>} env
 * @returns {boolean}
 */
function shouldTrustProxy(env) {
  return (
    env.VERCEL === '1' ||
    env.TRUST_PROXY === '1' ||
    Boolean(env.FLY_APP_NAME) ||
    Boolean(env.RENDER)
  );
}

/**
 * Collect configured secret env values for error redaction.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
function collectEnvSecrets(env) {
  return [
    env.GEMINI_API_KEY,
    env.WAQI_API_KEY,
    env.DATA_GOV_IN_API_KEY,
    env.NASA_FIRMS_MAP_KEY,
    env.UPSTASH_REDIS_REST_TOKEN
  ].filter(/** @type {(v: string | undefined) => v is string} */ ((v) => Boolean(v)));
}

/**
 * Build either an Upstash distributed rate limiter (when configured) or an in-memory sliding limiter.
 * @param {Record<string, string | undefined>} env
 * @param {() => number} now
 * @param {number} maxRequests
 * @returns {ReturnType<typeof createSlidingRateLimiter> | ReturnType<typeof createDistributedRateLimiter>}
 */
function buildRateLimiter(env, now, maxRequests) {
  const fallbackLimiter = createSlidingRateLimiter({ windowMs: 60_000, maxRequests, now });
  const redisUrl = (env.UPSTASH_REDIS_REST_URL ?? '').trim();
  const redisToken = (env.UPSTASH_REDIS_REST_TOKEN ?? '').trim();
  if (!redisUrl || !redisToken) {
    return fallbackLimiter;
  }
  return createDistributedRateLimiter({
    redisUrl,
    redisToken,
    windowMs: 60_000,
    maxRequests,
    fallbackLimiter,
    now
  });
}

/**
 * Resolve grounded air quality snapshot, active focus profile, and household impact
 * for /api/plan and /api/chat requests.
 * @param {ReturnType<typeof createAirQualityService>} airQualityService
 * @param {Record<string, unknown>} params
 * @param {string} lang
 * @returns {Promise<{ snapshot: Record<string, any>, focusProfile: string, impact: Record<string, any> }>}
 */
async function resolveRequestContext(airQualityService, params, lang) {
  const snapshot = await airQualityService.getAirQuality({
    preset: params.preset,
    city: params.city,
    lat: params.lat,
    lon: params.lon,
    calibratedAqi: params.calibratedAqi,
    calibratedPm25: params.calibratedPm25,
    lang
  });
  const firstProfile = Array.isArray(params.profiles) ? params.profiles[0] : undefined;
  const focusProfile = String(params.profile ?? firstProfile ?? 'commuter');
  const impact = calculateHouseholdImpact({
    ...params,
    profile: focusProfile,
    outdoorPm25: Number(snapshot.current.pm25)
  });
  return { snapshot, focusProfile, impact };
}

/**
 * Register /api/health and /api/aqi routes.
 * @param {ExpressApp} app
 * @param {{
 *   airQualityService: ReturnType<typeof createAirQualityService>,
 *   aqiLimiter: ReturnType<typeof createSlidingRateLimiter> | ReturnType<typeof createDistributedRateLimiter>,
 *   now: () => number
 * }} deps
 * @returns {void}
 */
function registerHealthAndAqiRoutes(app, { airQualityService, aqiLimiter, now }) {
  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      service: 'vayumitra',
      timestamp: new Date(now()).toISOString()
    });
  });

  app.get(
    '/api/aqi',
    rateLimitMiddleware(aqiLimiter, 'aqi'),
    asyncHandler(async (req, res) => {
      const check = validateAqiQuery(req.query);
      if (!check.ok) {
        sendError(res, 400, 'INVALID_QUERY', check.error);
        return;
      }
      const aqiQuery = { ...check.data };
      delete aqiQuery.lang;
      const snapshot = await airQualityService.getAirQuality(aqiQuery);
      res.setHeader(
        'Cache-Control',
        snapshot?.stale ? 'no-store' : 'public, s-maxage=300, stale-while-revalidate=900'
      );
      res.json(snapshot);
    })
  );
}

/**
 * Register /api/plan and /api/chat routes plus /api 404 fallback.
 * @param {ExpressApp} app
 * @param {{
 *   airQualityService: ReturnType<typeof createAirQualityService>,
 *   geminiService: ReturnType<typeof createGeminiService>,
 *   aiLimiter: ReturnType<typeof createSlidingRateLimiter> | ReturnType<typeof createDistributedRateLimiter>
 * }} deps
 * @returns {void}
 */
function registerAiAndFallbackRoutes(app, { airQualityService, geminiService, aiLimiter }) {
  app.post(
    '/api/plan',
    rateLimitMiddleware(aiLimiter, 'ai'),
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const check = validatePlanRequest(req.body);
      if (!check.ok) {
        sendError(res, 400, 'INVALID_REQUEST', check.error);
        return;
      }
      const v = check.data;
      const lang = String(v.lang);
      const { snapshot, focusProfile, impact } = await resolveRequestContext(airQualityService, v, lang);
      const baselinePlan = generateDeterministicPlan({ snapshot, impact, ...v, profile: focusProfile });
      const result = await geminiService.enhancePlan({ snapshot, impact, baselinePlan, validated: v });
      res.json(result);
    })
  );

  app.post(
    '/api/chat',
    rateLimitMiddleware(aiLimiter, 'ai'),
    asyncHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const check = validateChatRequest(req.body);
      if (!check.ok) {
        sendError(res, 400, 'INVALID_REQUEST', check.error);
        return;
      }
      const v = check.data;
      const lang = String(v.lang);
      const ctxParams = v.context && typeof v.context === 'object' ? /** @type {Record<string, unknown>} */ (v.context) : {};
      const { snapshot, impact } = await resolveRequestContext(airQualityService, ctxParams, lang);
      const result = await geminiService.answerChat({
        message: String(v.message),
        history: Array.isArray(v.history) ? v.history : [],
        lang,
        snapshot,
        impact
      });
      res.json(result);
    })
  );

  app.use('/api', (_req, res) => {
    sendError(res, 404, 'NOT_FOUND', 'API endpoint not found');
  });
}

/**
 * Create the configured Express application without binding a listening port.
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   now?: () => number,
 *   airQualityService?: ReturnType<typeof createAirQualityService>,
 *   geminiService?: ReturnType<typeof createGeminiService>,
 *   aqiLimiter?: ReturnType<typeof createSlidingRateLimiter> | ReturnType<typeof createDistributedRateLimiter>,
 *   aiLimiter?: ReturnType<typeof createSlidingRateLimiter> | ReturnType<typeof createDistributedRateLimiter>,
 *   publicDir?: string
 * }} [deps]
 * @returns {ExpressApp}
 */
export function createApp(deps = {}) {
  const env = deps.env ?? process.env;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const airQualityService = deps.airQualityService ?? createAirQualityService({ env, now });
  const geminiService = deps.geminiService ?? createGeminiService({ env, now });
  const aqiLimiter = deps.aqiLimiter ?? buildRateLimiter(env, now, 60);
  const aiLimiter = deps.aiLimiter ?? buildRateLimiter(env, now, 15);
  const publicDir = deps.publicDir ?? DEFAULT_PUBLIC_DIR;

  const app = express();
  if (shouldTrustProxy(env)) {
    app.set('trust proxy', 1);
  }

  applySecurityMiddleware(app);
  app.use('/api', express.json({ limit: '16kb', strict: true }));
  registerHealthAndAqiRoutes(app, { airQualityService, aqiLimiter, now });
  registerAiAndFallbackRoutes(app, { airQualityService, geminiService, aiLimiter });

  if (env.VERCEL !== '1') {
    app.use(express.static(publicDir, { index: 'index.html', dotfiles: 'deny', maxAge: '1h', etag: true }));
  }

  applyErrorMiddleware(app, collectEnvSecrets(env));
  return app;
}
